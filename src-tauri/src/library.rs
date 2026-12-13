use crate::db::{
    new_id, normalize_path_str, now_iso, Db, FolderSyncMode, LibraryFolder, LibraryScanResult,
    ScoreRecord, Setlist, SetlistItem,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::{BufReader, Read};
use std::path::{Component, Path, Prefix};
use walkdir::WalkDir;

const HASH_BUF_SIZE: usize = 64 * 1024;
pub const MAX_PDF_BYTES: usize = 200 * 1024 * 1024;
pub const MAX_SCAN_DEPTH: usize = 16;
pub const MAX_SCAN_FILES: usize = 5_000;

#[derive(Debug, Clone)]
pub struct DiscoveredPdf {
    pub file_path: String,
    pub filename: String,
    pub title: String,
    pub sha256: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SubfolderInspection {
    pub name: String,
    pub path: String,
    pub pdf_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FolderInspectionResult {
    pub folder_path: String,
    pub folder_name: String,
    pub has_pdf_subfolders: bool,
    pub subfolder_count: usize,
    pub subfolders: Vec<SubfolderInspection>,
    pub root_pdf_count: usize,
    pub total_pdf_count: usize,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum CreateFromFolderMode {
    Single,
    PerSubfolder,
}

#[derive(Debug, Clone)]
pub struct PlannedFolderPlaylist {
    pub name: String,
    pub source_folder_path: String,
    pub folder_sync_mode: FolderSyncMode,
    pub pdfs: Vec<DiscoveredPdf>,
}

pub(crate) fn format_path_error(msg: &str, path: &Path, err: &dyn std::fmt::Display) -> String {
    #[cfg(debug_assertions)]
    {
        format!("{msg} '{}': {err}", path.display())
    }
    #[cfg(not(debug_assertions))]
    {
        let _ = path;
        format!("{msg}: {err}")
    }
}

pub fn is_windows_reserved_name(name: &str) -> bool {
    let trimmed = name.trim_end_matches(['.', ' ']);
    let stem = trimmed.split('.').next().unwrap_or("");
    let upper = stem.to_ascii_uppercase();
    matches!(
        upper.as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    )
}

fn is_verbatim_disk_prefix(raw: &str) -> bool {
    let bytes = raw.as_bytes();
    raw.starts_with(r"\\?\")
        && bytes.len() >= 6
        && bytes[4].is_ascii_alphabetic()
        && bytes[5] == b':'
        && (bytes.len() == 6 || bytes[6] == b'\\' || bytes[6] == b'/')
}

pub fn is_unc_or_device_path(path: &Path) -> bool {
    let raw = path.to_string_lossy();
    let trimmed = raw.trim();
    let upper = trimmed.to_ascii_uppercase();
    if upper.starts_with(r"\\?\UNC\") || upper.starts_with("//?/UNC/") {
        return true;
    }
    if trimmed.starts_with(r"\\.\") || trimmed.starts_with("//./") {
        return true;
    }
    if (trimmed.starts_with(r"\\") || trimmed.starts_with("//"))
        && !is_verbatim_disk_prefix(trimmed)
    {
        return true;
    }

    for comp in path.components() {
        match comp {
            Component::Prefix(prefix) => match prefix.kind() {
                Prefix::UNC(_, _) | Prefix::VerbatimUNC(_, _) | Prefix::DeviceNS(_) => return true,
                Prefix::Verbatim(_) => return true,
                Prefix::Disk(_) | Prefix::VerbatimDisk(_) => {}
            },
            Component::Normal(seg) => {
                if let Some(s) = seg.to_str() {
                    if is_windows_reserved_name(s) {
                        return true;
                    }
                }
            }
            _ => {}
        }
    }

    false
}

pub fn validate_local_path(path: &Path) -> Result<(), String> {
    if path.as_os_str().is_empty() {
        return Err("Path cannot be empty".to_string());
    }
    if is_unc_or_device_path(path) {
        return Err("Network UNC and Windows device paths are not allowed".to_string());
    }
    Ok(())
}

/// Validate `.pdf` extension, `%PDF-` magic header, non-UNC/device path, and 200 MB size cap,
/// then compute lowercase hex SHA-256 in a single streaming pass.
pub fn validate_and_hash_pdf(path: &Path) -> Result<String, String> {
    validate_local_path(path)?;
    if !is_pdf_path(path) {
        return Err("Not a PDF file".to_string());
    }
    if !path.is_file() {
        return Err("PDF file does not exist".to_string());
    }

    let file = File::open(path).map_err(|e| format_path_error("Failed to open PDF", path, &e))?;
    if let Ok(meta) = file.metadata() {
        if meta.len() > MAX_PDF_BYTES as u64 {
            return Err("PDF file exceeds maximum allowed size (200 MB)".to_string());
        }
    }

    let mut reader = BufReader::with_capacity(HASH_BUF_SIZE, file.take((MAX_PDF_BYTES as u64) + 1));
    let mut header = [0u8; 5];
    let mut header_read = 0usize;
    while header_read < 5 {
        let n = reader
            .read(&mut header[header_read..])
            .map_err(|e| format_path_error("Failed to read PDF", path, &e))?;
        if n == 0 {
            break;
        }
        header_read += n;
    }

    if header_read < 5 || &header != b"%PDF-" {
        return Err("Invalid PDF file header".to_string());
    }

    let mut hasher = Sha256::new();
    hasher.update(header);
    let mut total_read = header_read;
    let mut buf = [0u8; HASH_BUF_SIZE];

    loop {
        let n = reader
            .read(&mut buf)
            .map_err(|e| format_path_error("Failed to read PDF", path, &e))?;
        if n == 0 {
            break;
        }
        total_read += n;
        if total_read > MAX_PDF_BYTES {
            return Err("PDF file exceeds maximum allowed size (200 MB)".to_string());
        }
        hasher.update(&buf[..n]);
    }

    Ok(hex::encode(hasher.finalize()))
}

/// Compute lowercase hex SHA-256 of a file using a streaming buffer.
pub fn sha256_file(path: &Path) -> Result<String, String> {
    let file = File::open(path).map_err(|e| format_path_error("Failed to open file", path, &e))?;
    let mut reader = BufReader::with_capacity(HASH_BUF_SIZE, file);
    let mut hasher = Sha256::new();
    let mut buf = [0u8; HASH_BUF_SIZE];

    loop {
        let n = reader
            .read(&mut buf)
            .map_err(|e| format_path_error("Failed to read file", path, &e))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }

    Ok(hex::encode(hasher.finalize()))
}

/// Derive a clean initial display title from a PDF filename stem.
pub fn derive_title_from_stem(path: &Path) -> String {
    let raw_stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("Namnlös not")
        .trim();

    if raw_stem.is_empty() {
        return "Namnlös not".to_string();
    }

    let had_spaces = raw_stem.contains(' ');
    let mut replaced = raw_stem.replace('_', " ");
    if !had_spaces {
        replaced = replaced.replace('-', " ");
    }

    let collapsed: String = replaced.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.is_empty() {
        raw_stem.to_string()
    } else {
        collapsed
    }
}

pub fn is_pdf_path(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| ext.eq_ignore_ascii_case("pdf"))
        .unwrap_or(false)
}

/// Walk the given library folders on disk and hash all discovered `.pdf` files.
/// Intended to be called without holding any DB mutex lock.
pub fn discover_pdfs_in_folders(folders: &[LibraryFolder]) -> Vec<DiscoveredPdf> {
    let mut seen_paths = HashSet::new();
    let mut discovered = Vec::new();
    let mut files_seen = 0usize;

    for folder in folders {
        let root = Path::new(&folder.path);
        if validate_local_path(root).is_err() || !root.is_dir() {
            continue;
        }

        for entry in WalkDir::new(root)
            .follow_links(false)
            .max_depth(MAX_SCAN_DEPTH)
            .into_iter()
            .flatten()
        {
            if !entry.file_type().is_file() {
                continue;
            }
            files_seen += 1;
            if files_seen > MAX_SCAN_FILES {
                break;
            }

            let path = entry.path();
            if !is_pdf_path(path) {
                continue;
            }

            let raw_str = path.to_string_lossy();
            let norm_path = normalize_path_str(&raw_str);
            if norm_path.is_empty() {
                continue;
            }

            #[cfg(target_os = "windows")]
            let dedup_key = norm_path.to_lowercase();
            #[cfg(not(target_os = "windows"))]
            let dedup_key = norm_path.clone();

            if !seen_paths.insert(dedup_key) {
                continue;
            }

            let sha256 = match validate_and_hash_pdf(path) {
                Ok(hash) => hash,
                Err(_) => continue,
            };

            let filename = path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("score.pdf")
                .to_string();
            let title = derive_title_from_stem(path);

            discovered.push(DiscoveredPdf {
                file_path: norm_path,
                filename,
                title,
                sha256,
            });
        }

        if files_seen > MAX_SCAN_FILES {
            break;
        }
    }

    discovered
}

/// Reconcile pre-discovered PDFs against SQLite (insert new, update changed hashes,
/// and relink moved/renamed files by SHA-256 when old `file_path` no longer exists).
pub fn reconcile_discovered_pdfs(
    db: &Db,
    discovered: Vec<DiscoveredPdf>,
    scoped_folder_paths: Option<&[String]>,
) -> Result<LibraryScanResult, String> {
    let mut added = 0usize;
    let mut updated = 0usize;
    let mut reconciled_ids = HashSet::new();

    for pdf in discovered {
        if let Some(existing) = db.get_score_by_path(&pdf.file_path)? {
            if existing.sha256 != pdf.sha256 {
                db.update_score_sha256(&existing.id, &pdf.sha256)?;
                updated += 1;
            }
            reconciled_ids.insert(existing.id);
            continue;
        }

        // Attempt SHA-256 content-hash reconciliation for moved or renamed files
        let candidates = db.find_scores_by_sha256(&pdf.sha256)?;
        let moved_match = candidates.into_iter().find(|cand| {
            !reconciled_ids.contains(&cand.id) && !Path::new(&cand.file_path).exists()
        });

        if let Some(matched) = moved_match {
            db.update_score_path_and_hash(
                &matched.id,
                &pdf.file_path,
                &pdf.filename,
                &pdf.sha256,
            )?;
            reconciled_ids.insert(matched.id);
            updated += 1;
        } else {
            let new_score = ScoreRecord {
                id: new_id(&pdf.file_path),
                file_path: pdf.file_path,
                sha256: pdf.sha256,
                title: pdf.title,
                filename: pdf.filename,
                page_count: 0,
                last_page: 1,
                last_opened_at: None,
                favorite: false,
                tags: Vec::new(),
                crop: None,
                saved_bpm: None,
                saved_time_signature: None,
                saved_pitch: None,
            };
            db.insert_score(&new_score)?;
            reconciled_ids.insert(new_score.id);
            added += 1;
        }
    }

    let scores = db.list_scores(None)?;
    let missing = scores
        .iter()
        .filter(|s| {
            let within_scope = match scoped_folder_paths {
                Some(roots) => roots.iter().any(|root| path_is_inside(&s.file_path, root)),
                None => true,
            };
            within_scope && !Path::new(&s.file_path).exists()
        })
        .count();

    Ok(LibraryScanResult {
        added,
        updated,
        missing,
        scores,
    })
}

fn normalize_for_prefix_check(raw: &str) -> String {
    let mut s = normalize_path_str(raw);
    #[cfg(target_os = "windows")]
    {
        s = s.to_lowercase();
    }
    s
}

fn path_is_inside(candidate: &str, folder_root: &str) -> bool {
    let c = normalize_for_prefix_check(candidate);
    let r = normalize_for_prefix_check(folder_root);
    if c.is_empty() || r.is_empty() {
        return false;
    }
    Path::new(&c).starts_with(Path::new(&r))
}

/// Scan linked library folders (or a single folder by id) and reconcile all PDFs.
pub fn scan_folders(db: &Db, folder_id: Option<&str>) -> Result<LibraryScanResult, String> {
    let folders = match folder_id {
        Some(id) => {
            let folder = db
                .get_folder(id)?
                .ok_or_else(|| format!("Library folder not found: {id}"))?;
            vec![folder]
        }
        None => db.list_folders()?,
    };

    let scoped_roots: Option<Vec<String>> =
        folder_id.map(|_| folders.iter().map(|f| f.path.clone()).collect());
    let discovered = discover_pdfs_in_folders(&folders);
    reconcile_discovered_pdfs(db, discovered, scoped_roots.as_deref())
}

/// Hash and prepare individual PDF paths on disk without holding a DB lock.
pub fn read_import_candidates(file_paths: &[String]) -> Result<Vec<DiscoveredPdf>, String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();

    for raw in file_paths {
        let raw_path = Path::new(raw.trim());
        validate_local_path(raw_path)?;

        let norm = normalize_path_str(raw);
        if norm.is_empty() {
            continue;
        }

        let path = Path::new(&norm);
        validate_local_path(path)?;

        #[cfg(target_os = "windows")]
        let key = norm.to_lowercase();
        #[cfg(not(target_os = "windows"))]
        let key = norm.clone();

        if !seen.insert(key) {
            continue;
        }

        let sha256 = validate_and_hash_pdf(path)?;
        let filename = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("score.pdf")
            .to_string();
        let title = derive_title_from_stem(path);

        out.push(DiscoveredPdf {
            file_path: norm,
            filename,
            title,
            sha256,
        });
    }

    Ok(out)
}

/// Reconcile pre-hashed single PDF imports against SQLite and return their ScoreRecords.
pub fn apply_import_candidates(
    db: &Db,
    candidates: Vec<DiscoveredPdf>,
) -> Result<Vec<ScoreRecord>, String> {
    let mut result = Vec::with_capacity(candidates.len());
    let mut used_ids = HashSet::new();

    for pdf in candidates {
        if let Some(existing) = db.get_score_by_path(&pdf.file_path)? {
            if existing.sha256 != pdf.sha256 {
                db.update_score_sha256(&existing.id, &pdf.sha256)?;
            }
            let fresh = db
                .get_score(&existing.id)?
                .ok_or_else(|| format!("Score missing after lookup: {}", existing.id))?;
            used_ids.insert(fresh.id.clone());
            result.push(fresh);
            continue;
        }

        let sha_matches = db.find_scores_by_sha256(&pdf.sha256)?;
        let moved_match = sha_matches
            .into_iter()
            .find(|c| !used_ids.contains(&c.id) && !Path::new(&c.file_path).exists());

        if let Some(matched) = moved_match {
            let updated = db.update_score_path_and_hash(
                &matched.id,
                &pdf.file_path,
                &pdf.filename,
                &pdf.sha256,
            )?;
            used_ids.insert(updated.id.clone());
            result.push(updated);
        } else {
            let new_score = ScoreRecord {
                id: new_id(&pdf.file_path),
                file_path: pdf.file_path,
                sha256: pdf.sha256,
                title: pdf.title,
                filename: pdf.filename,
                page_count: 0,
                last_page: 1,
                last_opened_at: None,
                favorite: false,
                tags: Vec::new(),
                crop: None,
                saved_bpm: None,
                saved_time_signature: None,
                saved_pitch: None,
            };
            db.insert_score(&new_score)?;
            used_ids.insert(new_score.id.clone());
            result.push(new_score);
        }
    }

    Ok(result)
}

/// Import one or more standalone PDF files into SQLite without linking their parent folder.
pub fn import_pdf_files(db: &Db, file_paths: &[String]) -> Result<Vec<ScoreRecord>, String> {
    let candidates = read_import_candidates(file_paths)?;
    apply_import_candidates(db, candidates)
}

fn normalize_swedish_nfd(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();
    while let Some(ch) = chars.next() {
        if let Some(&next) = chars.peek() {
            let composed = match (ch, next) {
                ('a', '\u{030a}') => Some('å'),
                ('A', '\u{030a}') => Some('Å'),
                ('a', '\u{0308}') => Some('ä'),
                ('A', '\u{0308}') => Some('Ä'),
                ('o', '\u{0308}') => Some('ö'),
                ('O', '\u{0308}') => Some('Ö'),
                _ => None,
            };
            if let Some(c) = composed {
                chars.next();
                out.push(c);
                continue;
            }
        }
        out.push(ch);
    }
    out
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum NaturalToken<'a> {
    Digits(&'a str),
    Text(&'a str),
}

fn tokenize_natural(s: &str) -> Vec<NaturalToken<'_>> {
    let mut tokens = Vec::new();
    let bytes = s.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        let is_digit = bytes[i].is_ascii_digit();
        let start = i;
        i += 1;
        while i < bytes.len() {
            if bytes[i].is_ascii_digit() == is_digit {
                i += 1;
            } else {
                break;
            }
        }
        if is_digit {
            tokens.push(NaturalToken::Digits(&s[start..i]));
        } else {
            // Ensure UTF-8 boundary alignment for non-ASCII characters inside text runs
            while i < bytes.len() && !s.is_char_boundary(i) {
                i += 1;
            }
            // Also consume any subsequent non-digit UTF-8 chars up to the next ASCII digit
            while i < bytes.len() && !bytes[i].is_ascii_digit() {
                i += 1;
                while i < bytes.len() && !s.is_char_boundary(i) {
                    i += 1;
                }
            }
            tokens.push(NaturalToken::Text(&s[start..i]));
        }
    }
    tokens
}

fn swedish_char_rank(ch: char) -> (u8, u32) {
    if !ch.is_alphanumeric() {
        return (0, ch as u32);
    }
    let lower = ch.to_lowercase().next().unwrap_or(ch);
    match lower {
        'a'..='z' => (2, (lower as u32) - ('a' as u32)),
        'å' => (2, 26),
        'ä' => (2, 27),
        'ö' => (2, 28),
        _ => (2, 100 + (lower as u32)),
    }
}

fn compare_digit_runs(a: &str, b: &str) -> Ordering {
    let a_trim = a.trim_start_matches('0');
    let b_trim = b.trim_start_matches('0');
    a_trim
        .len()
        .cmp(&b_trim.len())
        .then_with(|| a_trim.cmp(b_trim))
        .then_with(|| a.len().cmp(&b.len()))
}

fn compare_text_runs(a: &str, b: &str) -> Ordering {
    let mut a_chars = a.chars();
    let mut b_chars = b.chars();
    loop {
        match (a_chars.next(), b_chars.next()) {
            (Some(ac), Some(bc)) => {
                let ord = swedish_char_rank(ac).cmp(&swedish_char_rank(bc));
                if ord != Ordering::Equal {
                    return ord;
                }
            }
            (None, Some(_)) => return Ordering::Less,
            (Some(_), None) => return Ordering::Greater,
            (None, None) => return Ordering::Equal,
        }
    }
}

/// Natural filename comparison with numeric runs (`2 < 10 < 100`) and Swedish collation (`a..z < å < ä < ö`).
pub fn natural_compare_str(a: &str, b: &str) -> Ordering {
    let norm_a = normalize_swedish_nfd(a);
    let norm_b = normalize_swedish_nfd(b);
    let tokens_a = tokenize_natural(&norm_a);
    let tokens_b = tokenize_natural(&norm_b);

    for (ta, tb) in tokens_a.iter().zip(tokens_b.iter()) {
        let ord = match (ta, tb) {
            (NaturalToken::Digits(da), NaturalToken::Digits(db)) => compare_digit_runs(da, db),
            (NaturalToken::Text(xa), NaturalToken::Text(xb)) => compare_text_runs(xa, xb),
            (NaturalToken::Digits(_), NaturalToken::Text(xb)) => {
                let first = xb.chars().next().unwrap_or('a');
                if !first.is_alphanumeric() {
                    Ordering::Greater
                } else {
                    Ordering::Less
                }
            }
            (NaturalToken::Text(xa), NaturalToken::Digits(_)) => {
                let first = xa.chars().next().unwrap_or('a');
                if !first.is_alphanumeric() {
                    Ordering::Less
                } else {
                    Ordering::Greater
                }
            }
        };
        if ord != Ordering::Equal {
            return ord;
        }
    }

    tokens_a
        .len()
        .cmp(&tokens_b.len())
        .then_with(|| norm_a.cmp(&norm_b))
        .then_with(|| a.cmp(b))
}

pub fn validate_and_canonicalize_folder(folder_path: &str) -> Result<String, String> {
    let trimmed = folder_path.trim();
    if trimmed.is_empty() {
        return Err("Folder path cannot be empty".to_string());
    }
    let raw = Path::new(trimmed);
    validate_local_path(raw)?;
    if !raw.is_dir() {
        return Err("Selected path is not a folder".to_string());
    }
    let canonical = std::fs::canonicalize(raw)
        .map_err(|e| format_path_error("Failed to resolve folder", raw, &e))?;
    validate_local_path(&canonical)?;
    if !canonical.is_dir() {
        return Err("Selected path is not a folder".to_string());
    }
    let norm = normalize_path_str(&canonical.to_string_lossy());
    if norm.is_empty() {
        return Err("Folder path cannot be empty".to_string());
    }
    Ok(norm)
}

pub fn inspect_playlist_folder_on_disk(folder_path: &str) -> Result<FolderInspectionResult, String> {
    let norm_root = validate_and_canonicalize_folder(folder_path)?;
    let root = Path::new(&norm_root);

    let mut root_pdf_count = 0usize;
    let mut subfolder_counts: HashMap<String, usize> = HashMap::new();
    let mut files_seen = 0usize;
    let mut seen_paths = HashSet::new();

    for entry in WalkDir::new(root)
        .follow_links(false)
        .max_depth(MAX_SCAN_DEPTH)
        .into_iter()
        .flatten()
    {
        if !entry.file_type().is_file() {
            continue;
        }
        files_seen += 1;
        if files_seen > MAX_SCAN_FILES {
            break;
        }

        let path = entry.path();
        if !is_pdf_path(path) {
            continue;
        }

        let norm_file = normalize_path_str(&path.to_string_lossy());
        if norm_file.is_empty() {
            continue;
        }
        #[cfg(target_os = "windows")]
        let dedup_key = norm_file.to_lowercase();
        #[cfg(not(target_os = "windows"))]
        let dedup_key = norm_file;
        if !seen_paths.insert(dedup_key) {
            continue;
        }

        if validate_and_hash_pdf(path).is_err() {
            continue;
        }

        let Ok(rel) = path.strip_prefix(root) else {
            continue;
        };
        let segments: Vec<String> = rel
            .components()
            .filter_map(|c| match c {
                Component::Normal(s) => Some(s.to_string_lossy().into_owned()),
                _ => None,
            })
            .collect();

        if segments.len() == 1 {
            root_pdf_count += 1;
        } else if segments.len() >= 2 {
            *subfolder_counts.entry(segments[0].clone()).or_insert(0) += 1;
        }
    }

    let mut subfolders: Vec<SubfolderInspection> = subfolder_counts
        .into_iter()
        .filter(|(_, count)| *count > 0)
        .map(|(name, pdf_count)| SubfolderInspection {
            path: normalize_path_str(&root.join(&name).to_string_lossy()),
            name,
            pdf_count,
        })
        .collect();

    subfolders.sort_by(|a, b| natural_compare_str(&a.name, &b.name));

    let has_pdf_subfolders = !subfolders.is_empty();
    let subfolder_count = subfolders.len();
    let total_pdf_count = root_pdf_count + subfolders.iter().map(|s| s.pdf_count).sum::<usize>();
    let folder_name = root
        .file_name()
        .and_then(|n| n.to_str())
        .map(ToString::to_string)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| norm_root.clone());

    Ok(FolderInspectionResult {
        folder_path: norm_root,
        folder_name,
        has_pdf_subfolders,
        subfolder_count,
        subfolders,
        root_pdf_count,
        total_pdf_count,
    })
}

pub fn discover_pdfs_in_folder(
    folder_path: &str,
    recursive: bool,
) -> Result<Vec<DiscoveredPdf>, String> {
    let norm_root = validate_and_canonicalize_folder(folder_path)?;
    let root = Path::new(&norm_root);
    let max_depth = if recursive { MAX_SCAN_DEPTH } else { 1 };

    let mut seen_paths = HashSet::new();
    let mut discovered = Vec::new();
    let mut files_seen = 0usize;

    for entry in WalkDir::new(root)
        .follow_links(false)
        .max_depth(max_depth)
        .into_iter()
        .flatten()
    {
        if !entry.file_type().is_file() {
            continue;
        }
        files_seen += 1;
        if files_seen > MAX_SCAN_FILES {
            break;
        }

        let path = entry.path();
        if !is_pdf_path(path) {
            continue;
        }

        let norm_path = normalize_path_str(&path.to_string_lossy());
        if norm_path.is_empty() {
            continue;
        }

        #[cfg(target_os = "windows")]
        let dedup_key = norm_path.to_lowercase();
        #[cfg(not(target_os = "windows"))]
        let dedup_key = norm_path.clone();

        if !seen_paths.insert(dedup_key) {
            continue;
        }

        let sha256 = match validate_and_hash_pdf(path) {
            Ok(hash) => hash,
            Err(_) => continue,
        };

        let filename = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("score.pdf")
            .to_string();
        let title = derive_title_from_stem(path);

        discovered.push(DiscoveredPdf {
            file_path: norm_path,
            filename,
            title,
            sha256,
        });
    }

    discovered.sort_by(|a, b| {
        natural_compare_str(&a.filename, &b.filename)
            .then_with(|| natural_compare_str(&a.file_path, &b.file_path))
    });

    Ok(discovered)
}

pub fn prepare_folder_playlist_plan(
    folder_path: &str,
    mode: CreateFromFolderMode,
) -> Result<Vec<PlannedFolderPlaylist>, String> {
    let inspection = inspect_playlist_folder_on_disk(folder_path)?;
    if inspection.total_pdf_count == 0 {
        return Ok(Vec::new());
    }

    if mode == CreateFromFolderMode::Single || !inspection.has_pdf_subfolders {
        let pdfs = discover_pdfs_in_folder(&inspection.folder_path, true)?;
        if pdfs.is_empty() {
            return Ok(Vec::new());
        }
        return Ok(vec![PlannedFolderPlaylist {
            name: inspection.folder_name,
            source_folder_path: inspection.folder_path,
            folder_sync_mode: FolderSyncMode::Single,
            pdfs,
        }]);
    }

    let mut plans = Vec::new();
    for sub in inspection.subfolders {
        let pdfs = discover_pdfs_in_folder(&sub.path, true)?;
        if !pdfs.is_empty() {
            plans.push(PlannedFolderPlaylist {
                name: sub.name,
                source_folder_path: sub.path,
                folder_sync_mode: FolderSyncMode::Single,
                pdfs,
            });
        }
    }

    if inspection.root_pdf_count > 0 {
        let root_pdfs = discover_pdfs_in_folder(&inspection.folder_path, false)?;
        if !root_pdfs.is_empty() {
            plans.push(PlannedFolderPlaylist {
                name: format!("{} (övriga)", inspection.folder_name),
                source_folder_path: inspection.folder_path,
                folder_sync_mode: FolderSyncMode::Direct,
                pdfs: root_pdfs,
            });
        }
    }

    Ok(plans)
}

pub fn apply_folder_playlist_plan(
    db: &Db,
    plans: Vec<PlannedFolderPlaylist>,
) -> Result<Vec<Setlist>, String> {
    let mut created = Vec::with_capacity(plans.len());

    for plan in plans {
        if plan.pdfs.is_empty() {
            continue;
        }
        let matched_scores = apply_import_candidates(db, plan.pdfs)?;
        let mut seen_ids = HashSet::new();
        let mut items = Vec::new();
        for score in matched_scores {
            if seen_ids.insert(score.id.clone()) {
                items.push(SetlistItem {
                    score_id: score.id,
                    position: items.len() as i32,
                });
            }
        }
        if items.is_empty() {
            continue;
        }

        let now = now_iso();
        let sl = db.create_setlist_with_folder(
            &plan.name,
            Some(&plan.source_folder_path),
            Some(plan.folder_sync_mode),
            Some(&now),
        )?;
        let sl = db.set_setlist_items(&sl.id, items)?;
        created.push(sl);
    }

    Ok(created)
}

pub fn create_setlists_from_folder(
    db: &Db,
    folder_path: &str,
    mode: CreateFromFolderMode,
) -> Result<Vec<Setlist>, String> {
    let plans = prepare_folder_playlist_plan(folder_path, mode)?;
    apply_folder_playlist_plan(db, plans)
}

pub fn prepare_sync_folder(
    source_folder_path: &str,
    folder_sync_mode: Option<FolderSyncMode>,
) -> Result<Vec<DiscoveredPdf>, String> {
    let recursive = folder_sync_mode != Some(FolderSyncMode::Direct);
    discover_pdfs_in_folder(source_folder_path, recursive)
}

pub fn apply_sync_setlist_folder(
    db: &Db,
    setlist_id: &str,
    discovered: Vec<DiscoveredPdf>,
) -> Result<Setlist, String> {
    let matched_scores = apply_import_candidates(db, discovered)?;
    let candidate_ids: Vec<String> = matched_scores.into_iter().map(|s| s.id).collect();
    let now = now_iso();
    db.append_new_setlist_items_and_timestamp(setlist_id, &candidate_ids, &now)
}

pub fn sync_setlist_folder(db: &Db, setlist_id: &str) -> Result<Setlist, String> {
    let setlist = db
        .get_setlist(setlist_id)?
        .ok_or_else(|| format!("Setlist not found: {setlist_id}"))?;
    let source_folder_path = setlist
        .source_folder_path
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| format!("Setlist {setlist_id} is not linked to a folder"))?;

    let discovered = prepare_sync_folder(source_folder_path, setlist.folder_sync_mode)?;
    apply_sync_setlist_folder(db, setlist_id, discovered)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{
        AnnotationItem, CropMode, CropSettings, NormalizedPoint, ScoreMetadataPatch,
        StampAnnotation, StampType, UpsertBookmarkInput,
    };
    use std::fs;
    use std::path::PathBuf;

    struct TempTestDir {
        path: PathBuf,
    }

    impl TempTestDir {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("notl_sare_test_{}_{}", name, new_id(name)));
            fs::create_dir_all(&dir).unwrap();
            Self { path: dir }
        }
    }

    impl Drop for TempTestDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.path);
        }
    }

    #[test]
    fn title_derivation_handles_underscores_and_hyphens() {
        assert_eq!(
            derive_title_from_stem(Path::new("O_helga_natt-Bas.pdf")),
            "O helga natt Bas"
        );
        assert_eq!(
            derive_title_from_stem(Path::new("Vårsång - TTBB.PDF")),
            "Vårsång - TTBB"
        );
        assert_eq!(
            derive_title_from_stem(Path::new("psalm_23_a-dur.pdf")),
            "psalm 23 a dur"
        );
    }

    #[test]
    fn scan_folders_and_sha256_reconciliation_preserve_annotations_and_metadata() {
        let tmp = TempTestDir::new("reconcile");
        let folder_a = tmp.path.join("MappA");
        let sub_a = folder_a.join("Jul");
        let folder_b = tmp.path.join("MappB");
        fs::create_dir_all(&sub_a).unwrap();
        fs::create_dir_all(&folder_b).unwrap();

        let original_pdf = sub_a.join("stilla_natt.PDF");
        let pdf_bytes = b"%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n";
        fs::write(&original_pdf, pdf_bytes).unwrap();
        fs::write(sub_a.join("notes.txt"), b"ignore me").unwrap();

        let db = Db::open_in_memory().unwrap();
        let f_a = db.add_folder(&folder_a.to_string_lossy()).unwrap();

        let scan1 = scan_folders(&db, Some(&f_a.id)).unwrap();
        assert_eq!(scan1.added, 1);
        assert_eq!(scan1.updated, 0);
        assert_eq!(scan1.missing, 0);
        assert_eq!(scan1.scores[0].title, "stilla natt");

        let score_id = scan1.scores[0].id.clone();

        // Add metadata, bookmark, and annotation to the score
        db.update_score_metadata(
            &score_id,
            ScoreMetadataPatch {
                favorite: Some(true),
                saved_bpm: Some(Some(72)),
                crop: Some(Some(CropSettings {
                    mode: CropMode::Auto,
                    manual_box: None,
                    auto_cache: None,
                })),
                ..Default::default()
            },
        )
        .unwrap();

        db.upsert_bookmark(UpsertBookmarkInput {
            id: None,
            score_id: score_id.clone(),
            page_num: 2,
            label: "Vers 2".into(),
        })
        .unwrap();

        let mut page = db.get_page_annotations(&score_id, 1).unwrap();
        page.items.push(AnnotationItem::Stamp(StampAnnotation {
            id: "st1".into(),
            layer_id: "default".into(),
            stamp_type: StampType::Breath,
            position: NormalizedPoint { x: 0.4, y: 0.25 },
            scale: 1.0,
            rotation: None,
            color: "#d64545".into(),
            opacity: None,
        }));
        db.save_page_annotations(page).unwrap();

        // Move and rename the PDF into another linked folder
        let moved_pdf = folder_b.join("Stilla_natt_Bas_ny.pdf");
        fs::rename(&original_pdf, &moved_pdf).unwrap();

        db.add_folder(&folder_b.to_string_lossy()).unwrap();
        let scan2 = scan_folders(&db, None).unwrap();

        // Should have reconciled by SHA-256 instead of adding a duplicate!
        assert_eq!(scan2.added, 0);
        assert_eq!(scan2.updated, 1);
        assert_eq!(scan2.missing, 0);
        assert_eq!(scan2.scores.len(), 1);
        assert_eq!(scan2.scores[0].id, score_id);
        assert_eq!(scan2.scores[0].filename, "Stilla_natt_Bas_ny.pdf");
        assert!(scan2.scores[0].favorite);
        assert_eq!(scan2.scores[0].saved_bpm, Some(72));
        assert_eq!(db.list_bookmarks(&score_id).unwrap().len(), 1);
        assert_eq!(db.get_page_annotations(&score_id, 1).unwrap().items.len(), 1);

        // Removing the file reports missing = 1 without deleting user data
        fs::remove_file(&moved_pdf).unwrap();
        let scan3 = scan_folders(&db, None).unwrap();
        assert_eq!(scan3.missing, 1);
        assert_eq!(scan3.scores.len(), 1);
    }

    #[test]
    fn import_pdf_files_adds_standalone_and_is_idempotent() {
        let tmp = TempTestDir::new("import");
        let pdf_path = tmp.path.join("Ave-Maria.pdf");
        fs::write(&pdf_path, b"%PDF-1.4\n%%EOF\n").unwrap();

        let db = Db::open_in_memory().unwrap();
        let paths = vec![pdf_path.to_string_lossy().to_string()];

        let imported1 = import_pdf_files(&db, &paths).unwrap();
        assert_eq!(imported1.len(), 1);
        assert_eq!(imported1[0].title, "Ave Maria");

        let imported2 = import_pdf_files(&db, &paths).unwrap();
        assert_eq!(imported2.len(), 1);
        assert_eq!(imported2[0].id, imported1[0].id);
        assert_eq!(db.list_scores(None).unwrap().len(), 1);
    }

    #[test]
    fn rejects_fake_pdf_without_magic_header() {
        let tmp = TempTestDir::new("fake_pdf");
        let fake_pdf = tmp.path.join("not_a_pdf.pdf");
        fs::write(&fake_pdf, b"<html><script>alert(1)</script></html>").unwrap();

        let db = Db::open_in_memory().unwrap();
        let folder = db.add_folder(&tmp.path.to_string_lossy()).unwrap();
        let scan = scan_folders(&db, Some(&folder.id)).unwrap();
        assert_eq!(scan.added, 0);
        assert!(scan.scores.is_empty());

        let import_err = read_import_candidates(&[fake_pdf.to_string_lossy().to_string()]).unwrap_err();
        assert!(import_err.contains("Invalid PDF"));
    }

    #[test]
    fn rejects_unc_and_device_paths() {
        assert!(validate_local_path(Path::new(r"\\server\share\score.pdf")).is_err());
        assert!(validate_local_path(Path::new(r"\\?\UNC\server\share\score.pdf")).is_err());
        assert!(validate_local_path(Path::new(r"\\.\NUL")).is_err());
        assert!(validate_local_path(Path::new(r"C:\Music\CON.pdf")).is_err());
        assert!(validate_local_path(Path::new(r"C:\Music\LPT1.pdf")).is_err());
        assert!(validate_local_path(Path::new(r"C:\Music\AveMaria.pdf")).is_ok());
    }

    #[test]
    fn path_is_inside_handles_drive_roots_and_prefix_boundaries() {
        assert!(path_is_inside(r"C:\Scores\Choir\ave.pdf", r"C:\"));
        assert!(path_is_inside(r"C:\Scores\Choir\ave.pdf", r"C:\Scores"));
        assert!(!path_is_inside(r"C:\ScoresExtra\ave.pdf", r"C:\Scores"));
    }

    fn make_pdf_bytes(seed: &str) -> Vec<u8> {
        format!("%PDF-1.4\n% {seed}\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n")
            .into_bytes()
    }

    #[test]
    fn natural_compare_orders_numbers_swedish_letters_and_nfd() {
        let mut names = vec![
            "Stycke 100.pdf",
            "Stycke 10.pdf",
            "Stycke 2.pdf",
            "Stycke 1.pdf",
            "Överallt.pdf",
            "Änglarna.pdf",
            "Åtta sånger.pdf",
            "Adagio.pdf",
            "2 Songs.pdf",
        ];
        names.sort_by(|a, b| natural_compare_str(a, b));
        assert_eq!(
            names,
            vec![
                "2 Songs.pdf",
                "Adagio.pdf",
                "Stycke 1.pdf",
                "Stycke 2.pdf",
                "Stycke 10.pdf",
                "Stycke 100.pdf",
                "Åtta sånger.pdf",
                "Änglarna.pdf",
                "Överallt.pdf",
            ]
        );

        let mut nfd_list = vec![
            "Åtta.pdf",
            "Brahms o\u{0308}versa\u{0308}ttning.pdf",
            "Brahms ä.pdf",
            "Brahms n.pdf",
        ];
        nfd_list.sort_by(|a, b| natural_compare_str(a, b));
        assert_eq!(
            nfd_list,
            vec![
                "Brahms n.pdf",
                "Brahms ä.pdf",
                "Brahms o\u{0308}versa\u{0308}ttning.pdf",
                "Åtta.pdf",
            ]
        );
        assert_eq!(
            natural_compare_str(
                "Brahms ä.pdf",
                "Brahms o\u{0308}versa\u{0308}ttning.pdf"
            ),
            Ordering::Less
        );
        assert_eq!(
            natural_compare_str(
                "Brahms o\u{0308}versa\u{0308}ttning.pdf",
                "Åtta.pdf"
            ),
            Ordering::Less
        );
    }

    #[test]
    fn inspects_and_imports_sonerna_tree_with_nested_pdfs_root_pdf_and_non_pdf_filtering() {
        let tmp = TempTestDir::new("sonerna_tree");
        let root = tmp.path.join("Sönerna");
        fs::create_dir_all(root.join("_Dryckesvisor").join("Dryckesvisor")).unwrap();
        fs::create_dir_all(
            root.join("2024-12 Julprojekt")
                .join("Scores")
                .join("I furuskogen - Peterson-Berger"),
        )
        .unwrap();
        fs::create_dir_all(
            root.join("2024-12 Julprojekt")
                .join("Scores")
                .join(".mscbackup"),
        )
        .unwrap();
        fs::create_dir_all(root.join("2025-03 Sånger från Norden")).unwrap();
        fs::create_dir_all(root.join("OnlyNonPdf")).unwrap();

        // Root PDF
        fs::write(root.join("Arrak eller död.pdf"), make_pdf_bytes("arrak")).unwrap();

        // Depth-3 nested PDFs with 0 direct PDFs in _Dryckesvisor
        fs::write(
            root.join("_Dryckesvisor")
                .join("Dryckesvisor")
                .join("Helan_går!.pdf"),
            make_pdf_bytes("helan"),
        )
        .unwrap();
        fs::write(
            root.join("_Dryckesvisor")
                .join("Dryckesvisor")
                .join("Punschen kommer.pdf"),
            make_pdf_bytes("punsch"),
        )
        .unwrap();

        // Depth-2, 3, 4 PDFs + ignored .mp3, .mscz, .mscbackup
        fs::write(
            root.join("2024-12 Julprojekt")
                .join("Jul, jul, strålande jul.pdf"),
            make_pdf_bytes("jul"),
        )
        .unwrap();
        fs::write(
            root.join("2024-12 Julprojekt").join("rehearsal.mp3"),
            b"FAKE_MP3",
        )
        .unwrap();
        fs::write(
            root.join("2024-12 Julprojekt")
                .join("Scores")
                .join("In Paradisum.pdf"),
            make_pdf_bytes("paradisum"),
        )
        .unwrap();
        fs::write(
            root.join("2024-12 Julprojekt")
                .join("Scores")
                .join("I furuskogen - Peterson-Berger")
                .join("I furuskogen.pdf"),
            make_pdf_bytes("furuskogen"),
        )
        .unwrap();
        fs::write(
            root.join("2024-12 Julprojekt")
                .join("Scores")
                .join("I furuskogen - Peterson-Berger")
                .join("I furuskogen.mscz"),
            b"FAKE_MSCZ",
        )
        .unwrap();
        fs::write(
            root.join("2024-12 Julprojekt")
                .join("Scores")
                .join(".mscbackup")
                .join("backup.mscz~"),
            b"FAKE_BACKUP",
        )
        .unwrap();

        // Non-PDF-only subfolder should be completely ignored
        fs::write(root.join("OnlyNonPdf").join("notes.txt"), b"hello").unwrap();

        // Natural sort sequence
        let norden = root.join("2025-03 Sånger från Norden");
        fs::write(
            norden.join("4 Songs of Love_ No. 10.pdf"),
            make_pdf_bytes("no10"),
        )
        .unwrap();
        fs::write(
            norden.join("4 Songs of Love_ No. 2.pdf"),
            make_pdf_bytes("no2"),
        )
        .unwrap();
        fs::write(
            norden.join("4 Songs of Love_ No. 1.pdf"),
            make_pdf_bytes("no1"),
        )
        .unwrap();

        let root_str = root.to_string_lossy().into_owned();
        let inspection = inspect_playlist_folder_on_disk(&root_str).unwrap();
        assert!(inspection.has_pdf_subfolders);
        assert_eq!(inspection.subfolder_count, 3);
        assert_eq!(inspection.root_pdf_count, 1);
        assert_eq!(inspection.total_pdf_count, 9);
        assert!(inspection
            .subfolders
            .iter()
            .any(|s| s.name == "_Dryckesvisor" && s.pdf_count == 2));
        assert!(inspection
            .subfolders
            .iter()
            .any(|s| s.name == "2024-12 Julprojekt" && s.pdf_count == 3));
        assert!(!inspection
            .subfolders
            .iter()
            .any(|s| s.name == "OnlyNonPdf"));

        // Per-subfolder import
        let db = Db::open_in_memory().unwrap();
        let created =
            create_setlists_from_folder(&db, &root_str, CreateFromFolderMode::PerSubfolder)
                .unwrap();
        assert_eq!(created.len(), 4); // 3 subfolders + 1 root ("Sönerna (övriga)")

        let dryck = created.iter().find(|s| s.name == "_Dryckesvisor").unwrap();
        assert_eq!(dryck.items.len(), 2);
        assert_eq!(dryck.folder_sync_mode, Some(FolderSyncMode::Single));

        let jul = created
            .iter()
            .find(|s| s.name == "2024-12 Julprojekt")
            .unwrap();
        assert_eq!(jul.items.len(), 3);

        let root_sl = created
            .iter()
            .find(|s| s.name == "Sönerna (övriga)")
            .unwrap();
        assert_eq!(root_sl.items.len(), 1);
        assert_eq!(root_sl.folder_sync_mode, Some(FolderSyncMode::Direct));

        let norden_sl = created
            .iter()
            .find(|s| s.name == "2025-03 Sånger från Norden")
            .unwrap();
        let all_scores = db.list_scores(None).unwrap();
        let norden_files: Vec<String> = norden_sl
            .items
            .iter()
            .map(|it| {
                all_scores
                    .iter()
                    .find(|s| s.id == it.score_id)
                    .unwrap()
                    .filename
                    .clone()
            })
            .collect();
        assert_eq!(
            norden_files,
            vec![
                "4 Songs of Love_ No. 1.pdf",
                "4 Songs of Love_ No. 2.pdf",
                "4 Songs of Love_ No. 10.pdf",
            ]
        );

        // Non-PDF-only folder returns 0 playlists and never creates empty setlists
        let non_pdf_dir = root.join("OnlyNonPdf").to_string_lossy().into_owned();
        let empty_created =
            create_setlists_from_folder(&db, &non_pdf_dir, CreateFromFolderMode::Single).unwrap();
        assert!(empty_created.is_empty());

        // Single-folder mode imports all 9 PDFs into 1 playlist
        let single_db = Db::open_in_memory().unwrap();
        let single_created =
            create_setlists_from_folder(&single_db, &root_str, CreateFromFolderMode::Single)
                .unwrap();
        assert_eq!(single_created.len(), 1);
        assert_eq!(single_created[0].items.len(), 9);
    }

    #[test]
    fn folder_import_preserves_metadata_without_stealing_duplicate_sha_and_sync_preserves_order() {
        let tmp = TempTestDir::new("sync_reconcile");
        let folder_2025 = tmp.path.join("2025-12 julkonsert");
        let folder_2026 = tmp.path.join("2026-12 julkonsert");
        let folder_moved = tmp.path.join("2026-04 Vår");
        fs::create_dir_all(&folder_2025).unwrap();
        fs::create_dir_all(&folder_2026).unwrap();
        fs::create_dir_all(&folder_moved).unwrap();

        let shared_psalm = make_pdf_bytes("psalm24-shared");
        let ding_bytes = make_pdf_bytes("ding-dong");
        let moved_bytes = make_pdf_bytes("glad-sasom-moved");

        let psalm_2025_path = folder_2025.join("Psalm 24.pdf");
        let psalm_2026_path = folder_2026.join("Psalm 24.pdf");
        let ding_2026_path = folder_2026.join("Ding Dong.pdf");
        let old_moved_path = tmp.path.join("Old_Glad.pdf");
        let new_moved_path = folder_moved.join("New_Glad.pdf");

        fs::write(&psalm_2025_path, &shared_psalm).unwrap();
        fs::write(&psalm_2026_path, &shared_psalm).unwrap();
        fs::write(&ding_2026_path, &ding_bytes).unwrap();
        fs::write(&new_moved_path, &moved_bytes).unwrap();
        // old_moved_path does NOT exist on disk (simulating moved file)

        let db = Db::open_in_memory().unwrap();

        // Pre-populate 2025 Psalm 24 (exists on disk!) and Old_Glad (missing on disk!)
        let imported_2025 =
            import_pdf_files(&db, &[psalm_2025_path.to_string_lossy().into_owned()]).unwrap();
        let psalm_2025_id = imported_2025[0].id.clone();
        db.update_score_metadata(
            &psalm_2025_id,
            ScoreMetadataPatch {
                saved_bpm: Some(Some(84)),
                saved_time_signature: Some(Some(crate::db::TimeSignature::FourFour)),
                saved_pitch: Some(Some(crate::db::SavedPitch {
                    midi_notes: vec![48, 52, 55],
                    label: None,
                    octave_offset: None,
                })),
                ..Default::default()
            },
        )
        .unwrap();
        let mut p2025_ann = db.get_page_annotations(&psalm_2025_id, 1).unwrap();
        p2025_ann.items.push(AnnotationItem::Stamp(StampAnnotation {
            id: "psalm-ann-1".into(),
            layer_id: "default".into(),
            stamp_type: StampType::Fermata,
            position: NormalizedPoint { x: 0.5, y: 0.5 },
            scale: 1.0,
            rotation: None,
            color: "#d64545".into(),
            opacity: None,
        }));
        db.save_page_annotations(p2025_ann).unwrap();

        let moved_sha = validate_and_hash_pdf(&new_moved_path).unwrap();
        let old_score = ScoreRecord {
            id: "old-glad-id".into(),
            file_path: normalize_path_str(&old_moved_path.to_string_lossy()),
            sha256: moved_sha,
            title: "Glad såsom fågeln".into(),
            filename: "Old_Glad.pdf".into(),
            page_count: 2,
            last_page: 1,
            last_opened_at: None,
            favorite: false,
            tags: vec![],
            crop: None,
            saved_bpm: Some(112),
            saved_time_signature: Some(crate::db::TimeSignature::ThreeFour),
            saved_pitch: Some(crate::db::SavedPitch {
                midi_notes: vec![50],
                label: None,
                octave_offset: None,
            }),
        };
        db.insert_score(&old_score).unwrap();
        let mut glad_ann = db.get_page_annotations("old-glad-id", 1).unwrap();
        glad_ann.items.push(AnnotationItem::Stamp(StampAnnotation {
            id: "glad-ann-1".into(),
            layer_id: "default".into(),
            stamp_type: StampType::Breath,
            position: NormalizedPoint { x: 0.2, y: 0.2 },
            scale: 1.0,
            rotation: None,
            color: "#d64545".into(),
            opacity: None,
        }));
        db.save_page_annotations(glad_ann).unwrap();

        // Import 2026-12 julkonsert: Psalm 24 shares SHA with existing 2025 file on disk -> must NOT steal!
        let jul_2026_sl = create_setlists_from_folder(
            &db,
            &folder_2026.to_string_lossy(),
            CreateFromFolderMode::Single,
        )
        .unwrap()
        .into_iter()
        .next()
        .unwrap();
        assert_eq!(jul_2026_sl.items.len(), 2);

        let kept_2025 = db.get_score(&psalm_2025_id).unwrap().unwrap();
        assert_eq!(
            kept_2025.file_path,
            normalize_path_str(&psalm_2025_path.to_string_lossy())
        );
        assert_eq!(kept_2025.saved_bpm, Some(84));
        assert_eq!(
            db.get_page_annotations(&psalm_2025_id, 1)
                .unwrap()
                .items
                .len(),
            1
        );
        assert!(!jul_2026_sl
            .items
            .iter()
            .any(|i| i.score_id == psalm_2025_id));

        // Import 2026-04 Vår: old_moved_path does NOT exist -> relinks by SHA-256 preserving metadata/anns!
        let var_sl = create_setlists_from_folder(
            &db,
            &folder_moved.to_string_lossy(),
            CreateFromFolderMode::Single,
        )
        .unwrap()
        .into_iter()
        .next()
        .unwrap();
        assert_eq!(var_sl.items.len(), 1);
        assert_eq!(var_sl.items[0].score_id, "old-glad-id");
        let relinked = db.get_score("old-glad-id").unwrap().unwrap();
        assert_eq!(relinked.saved_bpm, Some(112));
        assert_eq!(
            relinked.saved_time_signature,
            Some(crate::db::TimeSignature::ThreeFour)
        );
        assert_eq!(
            relinked.saved_pitch.as_ref().unwrap().midi_notes,
            vec![50]
        );
        assert_eq!(
            db.get_page_annotations("old-glad-id", 1)
                .unwrap()
                .items
                .len(),
            1
        );

        // Manually reorder jul_2026_sl (reverse items), add 2 new PDFs, and sync_setlist_folder
        let reversed: Vec<SetlistItem> = jul_2026_sl
            .items
            .iter()
            .rev()
            .enumerate()
            .map(|(idx, item)| SetlistItem {
                score_id: item.score_id.clone(),
                position: idx as i32,
            })
            .collect();
        let reordered = db.set_setlist_items(&jul_2026_sl.id, reversed).unwrap();
        let original_first = reordered.items[0].score_id.clone();
        let original_second = reordered.items[1].score_id.clone();

        fs::write(
            folder_2026.join("Bonus 10.pdf"),
            make_pdf_bytes("bonus-10"),
        )
        .unwrap();
        fs::write(folder_2026.join("Bonus 2.pdf"), make_pdf_bytes("bonus-2")).unwrap();

        let synced = sync_setlist_folder(&db, &jul_2026_sl.id).unwrap();
        assert_eq!(synced.items.len(), 4);
        assert_eq!(synced.items[0].score_id, original_first);
        assert_eq!(synced.items[1].score_id, original_second);

        let all_scores = db.list_scores(None).unwrap();
        let third_name = &all_scores
            .iter()
            .find(|s| s.id == synced.items[2].score_id)
            .unwrap()
            .filename;
        let fourth_name = &all_scores
            .iter()
            .find(|s| s.id == synced.items[3].score_id)
            .unwrap()
            .filename;
        assert_eq!(third_name, "Bonus 2.pdf");
        assert_eq!(fourth_name, "Bonus 10.pdf");
    }
}
