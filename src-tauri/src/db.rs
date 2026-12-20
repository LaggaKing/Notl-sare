use chrono::{SecondsFormat, Utc};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Deserializer, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

static ID_COUNTER: AtomicU64 = AtomicU64::new(1);

pub fn now_iso() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}

pub fn new_id(salt: &str) -> String {
    let seq = ID_COUNTER.fetch_add(1, Ordering::Relaxed);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let pid = std::process::id();

    let mut hasher = Sha256::new();
    hasher.update(nanos.to_le_bytes());
    hasher.update(pid.to_le_bytes());
    hasher.update(seq.to_le_bytes());
    hasher.update(salt.as_bytes());
    let digest = hasher.finalize();
    let hex_str = hex::encode(&digest[..16]);

    format!(
        "{}-{}-{}-{}-{}",
        &hex_str[0..8],
        &hex_str[8..12],
        &hex_str[12..16],
        &hex_str[16..20],
        &hex_str[20..32]
    )
}

pub fn normalize_path_str(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }

    let path = Path::new(trimmed);
    let resolved = if path.exists() {
        std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
    } else {
        path.to_path_buf()
    };

    let mut s = resolved.to_string_lossy().into_owned();

    #[cfg(target_os = "windows")]
    {
        if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
            s = format!(r"\\{}", rest);
        } else if let Some(rest) = s.strip_prefix(r"\\?\") {
            s = rest.to_string();
        }
        s = s.replace('/', "\\");
        while s.len() > 3 && s.ends_with('\\') {
            s.pop();
        }
        // Handle bare UNC root or trailing slash on non-drive paths cleanly
        if s.len() > 1 && !s.ends_with(":\\") && s.ends_with('\\') {
            s.pop();
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        while s.len() > 1 && s.ends_with('/') {
            s.pop();
        }
    }

    s
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NormalizedPoint {
    pub x: f64,
    pub y: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StrokePoint {
    pub x: f64,
    pub y: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub p: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NormalizedRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum CropMode {
    Auto,
    Manual,
    None,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CropSettings {
    pub mode: CropMode,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub manual_box: Option<NormalizedRect>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub auto_cache: Option<BTreeMap<u32, NormalizedRect>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub enum TimeSignature {
    #[serde(rename = "2/4")]
    TwoFour,
    #[serde(rename = "3/4")]
    ThreeFour,
    #[serde(rename = "4/4")]
    FourFour,
    #[serde(rename = "6/8")]
    SixEight,
    #[serde(rename = "3/8")]
    ThreeEight,
    #[serde(rename = "5/4")]
    FiveFour,
}

impl TimeSignature {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::TwoFour => "2/4",
            Self::ThreeFour => "3/4",
            Self::FourFour => "4/4",
            Self::SixEight => "6/8",
            Self::ThreeEight => "3/8",
            Self::FiveFour => "5/4",
        }
    }

    pub fn from_str_opt(s: &str) -> Option<Self> {
        match s {
            "2/4" => Some(Self::TwoFour),
            "3/4" => Some(Self::ThreeFour),
            "4/4" => Some(Self::FourFour),
            "6/8" => Some(Self::SixEight),
            "3/8" => Some(Self::ThreeEight),
            "5/4" => Some(Self::FiveFour),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SavedPitch {
    pub midi_notes: Vec<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub octave_offset: Option<i32>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ScoreRecord {
    pub id: String,
    pub file_path: String,
    pub sha256: String,
    pub title: String,
    pub filename: String,
    pub page_count: u32,
    pub last_page: u32,
    pub last_opened_at: Option<String>,
    pub favorite: bool,
    pub tags: Vec<String>,
    pub crop: Option<CropSettings>,
    pub saved_bpm: Option<u32>,
    pub saved_time_signature: Option<TimeSignature>,
    pub saved_pitch: Option<SavedPitch>,
}

fn deserialize_some<'de, T, D>(deserializer: D) -> Result<Option<T>, D::Error>
where
    T: Deserialize<'de>,
    D: Deserializer<'de>,
{
    Deserialize::deserialize(deserializer).map(Some)
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ScoreMetadataPatch {
    pub title: Option<String>,
    pub page_count: Option<u32>,
    pub last_page: Option<u32>,
    #[serde(default, deserialize_with = "deserialize_some")]
    pub last_opened_at: Option<Option<String>>,
    pub favorite: Option<bool>,
    pub tags: Option<Vec<String>>,
    #[serde(default, deserialize_with = "deserialize_some")]
    pub crop: Option<Option<CropSettings>>,
    #[serde(default, deserialize_with = "deserialize_some")]
    pub saved_bpm: Option<Option<u32>>,
    #[serde(default, deserialize_with = "deserialize_some")]
    pub saved_time_signature: Option<Option<TimeSignature>>,
    #[serde(default, deserialize_with = "deserialize_some")]
    pub saved_pitch: Option<Option<SavedPitch>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LibraryFolder {
    pub id: String,
    pub path: String,
    pub added_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LibraryScanResult {
    pub added: usize,
    pub updated: usize,
    pub missing: usize,
    pub scores: Vec<ScoreRecord>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Bookmark {
    pub id: String,
    pub score_id: String,
    pub page_num: u32,
    pub label: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UpsertBookmarkInput {
    pub id: Option<String>,
    pub score_id: String,
    pub page_num: u32,
    pub label: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SetlistItem {
    pub score_id: String,
    pub position: i32,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum FolderSyncMode {
    Single,
    Subfolder,
    Direct,
}

impl FolderSyncMode {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Single => "single",
            Self::Subfolder => "subfolder",
            Self::Direct => "direct",
        }
    }

    pub fn from_str_opt(s: &str) -> Option<Self> {
        match s.trim() {
            "single" => Some(Self::Single),
            "subfolder" => Some(Self::Subfolder),
            "direct" => Some(Self::Direct),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Setlist {
    pub id: String,
    pub name: String,
    pub created_at: String,
    pub items: Vec<SetlistItem>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_folder_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub folder_sync_mode: Option<FolderSyncMode>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_synced_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AnnotationLayer {
    pub id: String,
    pub name: String,
    pub visible: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub locked: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum StampType {
    Breath,
    NoBreath,
    Caesura,
    Fermata,
    Cutoff,
    PitchUp,
    PitchDown,
    Sharp,
    Flat,
    Natural,
    HalfStep,
    WholeStep,
    Ppp,
    Pp,
    P,
    Mp,
    Mf,
    F,
    Ff,
    Fff,
    Sfz,
    Fp,
    CrescText,
    DimText,
    CrescHairpin,
    DimHairpin,
    Accent,
    Staccato,
    Tenuto,
    Marcato,
    Segno,
    Coda,
    Dc,
    Ds,
    Fine,
    RepeatStart,
    RepeatEnd,
    TurnPage,
    WatchConductor,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum StrokeTool {
    Pen,
    Highlighter,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ShapeType {
    Line,
    Bracket,
    Circle,
    Oval,
    Slur,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StrokeAnnotation {
    pub id: String,
    pub layer_id: String,
    pub tool: StrokeTool,
    pub points: Vec<StrokePoint>,
    pub color: String,
    pub width: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub opacity: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub multiply: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ShapeAnnotation {
    pub id: String,
    pub layer_id: String,
    pub shape_type: ShapeType,
    pub start: NormalizedPoint,
    pub end: NormalizedPoint,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub control: Option<NormalizedPoint>,
    pub color: String,
    pub width: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub opacity: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StampAnnotation {
    pub id: String,
    pub layer_id: String,
    pub stamp_type: StampType,
    pub position: NormalizedPoint,
    pub scale: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rotation: Option<f64>,
    pub color: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub opacity: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TextAnnotation {
    pub id: String,
    pub layer_id: String,
    pub position: NormalizedPoint,
    pub text: String,
    pub font_size: f64,
    pub color: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bg_color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub opacity: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum AnnotationItem {
    Stroke(StrokeAnnotation),
    Shape(ShapeAnnotation),
    Stamp(StampAnnotation),
    Text(TextAnnotation),
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PageAnnotations {
    pub score_id: String,
    pub page_num: u32,
    pub layers: Vec<AnnotationLayer>,
    pub items: Vec<AnnotationItem>,
    pub updated_at: String,
}

impl PageAnnotations {
    pub fn empty_default(score_id: &str, page_num: u32) -> Self {
        Self {
            score_id: score_id.to_string(),
            page_num,
            layers: vec![AnnotationLayer {
                id: "default".to_string(),
                name: "Anteckningar".to_string(),
                visible: true,
                locked: None,
            }],
            items: Vec::new(),
            updated_at: String::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
struct StoredPageAnnotationPayload {
    #[serde(default)]
    layers: Vec<AnnotationLayer>,
    #[serde(default)]
    items: Vec<AnnotationItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum AppLanguage {
    Sv,
    En,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum NoteNaming {
    Auto,
    Sv,
    En,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum AppTheme {
    Dark,
    Light,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum PaperTint {
    None,
    Warm,
    Night,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum VoiceProfile {
    Bass,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ReadingMode {
    Page,
    Vertical,
    Horizontal,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum AnnotationToolbarDock {
    Top,
    Bottom,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum AnnotationTool {
    Select,
    Highlighter,
    Pen,
    Eraser,
    Shape,
    Stamp,
    Text,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum StrokeSizePreset {
    S,
    M,
    L,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct AnnotationToolState {
    pub tool: AnnotationTool,
    pub highlighter_color: String,
    pub highlighter_size: StrokeSizePreset,
    pub highlighter_opacity: f64,
    pub pen_color: String,
    pub pen_size: StrokeSizePreset,
    pub pen_opacity: f64,
    pub shape_type: ShapeType,
    pub shape_color: String,
    pub shape_size: StrokeSizePreset,
    pub shape_opacity: f64,
    pub stamp_type: StampType,
    pub stamp_color: String,
    pub stamp_size: StrokeSizePreset,
    pub stamp_opacity: f64,
    pub text_color: String,
    pub text_size: StrokeSizePreset,
    pub text_opacity: f64,
}

impl Default for AnnotationToolState {
    fn default() -> Self {
        Self {
            tool: AnnotationTool::Highlighter,
            highlighter_color: "#f7c948".to_string(),
            highlighter_size: StrokeSizePreset::M,
            highlighter_opacity: 0.48,
            pen_color: "#d64545".to_string(),
            pen_size: StrokeSizePreset::M,
            pen_opacity: 1.0,
            shape_type: ShapeType::Slur,
            shape_color: "#d64545".to_string(),
            shape_size: StrokeSizePreset::M,
            shape_opacity: 1.0,
            stamp_type: StampType::Breath,
            stamp_color: "#d64545".to_string(),
            stamp_size: StrokeSizePreset::M,
            stamp_opacity: 1.0,
            text_color: "#141416".to_string(),
            text_size: StrokeSizePreset::M,
            text_opacity: 1.0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum SortDirection {
    Asc,
    Desc,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum LibraryTabMode {
    Scores,
    Setlists,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum LibrarySortField {
    Title,
    Recent,
    Pages,
    Bpm,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum SetlistSortField {
    Name,
    Created,
    Count,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum SetlistItemSortField {
    Position,
    Title,
    Recent,
    Pages,
    Bpm,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct LibrarySortConfig {
    pub field: LibrarySortField,
    pub dir: SortDirection,
}

impl Default for LibrarySortConfig {
    fn default() -> Self {
        Self {
            field: LibrarySortField::Title,
            dir: SortDirection::Asc,
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct LibraryScoreFilters {
    pub favorites: bool,
    pub recent: bool,
    pub has_pitch: bool,
    pub has_bpm: bool,
    pub tags: Vec<String>,
    pub folders: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct SetlistSortConfig {
    pub field: SetlistSortField,
    pub dir: SortDirection,
}

impl Default for SetlistSortConfig {
    fn default() -> Self {
        Self {
            field: SetlistSortField::Name,
            dir: SortDirection::Asc,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum SetlistSourceFilter {
    All,
    Folder,
    Manual,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SetlistEmptinessFilter {
    All,
    NonEmpty,
    Empty,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct SetlistFilters {
    pub source: SetlistSourceFilter,
    pub emptiness: SetlistEmptinessFilter,
}

impl Default for SetlistFilters {
    fn default() -> Self {
        Self {
            source: SetlistSourceFilter::All,
            emptiness: SetlistEmptinessFilter::All,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct SetlistItemSortConfig {
    pub field: SetlistItemSortField,
    pub dir: SortDirection,
}

impl Default for SetlistItemSortConfig {
    fn default() -> Self {
        Self {
            field: SetlistItemSortField::Position,
            dir: SortDirection::Asc,
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct SetlistItemFilters {
    pub favorites: bool,
    pub has_pitch: bool,
    pub has_bpm: bool,
    pub tags: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct LibraryNavigationState {
    pub active_tab: LibraryTabMode,
    pub selected_setlist_id: Option<String>,
    pub search_query: String,
    pub library_sort: LibrarySortConfig,
    pub library_filters: LibraryScoreFilters,
    pub setlist_sort: SetlistSortConfig,
    pub setlist_filters: SetlistFilters,
    pub setlist_item_sort: SetlistItemSortConfig,
    pub setlist_item_filters: SetlistItemFilters,
}

impl Default for LibraryNavigationState {
    fn default() -> Self {
        Self {
            active_tab: LibraryTabMode::Scores,
            selected_setlist_id: None,
            search_query: String::new(),
            library_sort: LibrarySortConfig::default(),
            library_filters: LibraryScoreFilters::default(),
            setlist_sort: SetlistSortConfig::default(),
            setlist_filters: SetlistFilters::default(),
            setlist_item_sort: SetlistItemSortConfig::default(),
            setlist_item_filters: SetlistItemFilters::default(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct ReaderPreferences {
    pub zoom_scale: f64,
    pub half_page_mode: Option<bool>,
}

impl Default for ReaderPreferences {
    fn default() -> Self {
        Self {
            zoom_scale: 1.0,
            half_page_mode: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct AnnotationPreferences {
    pub show_all_annotations: bool,
    pub active_layer_id: String,
    pub toolbar_collapsed: bool,
}

impl Default for AnnotationPreferences {
    fn default() -> Self {
        Self {
            show_all_annotations: true,
            active_layer_id: "default".to_string(),
            toolbar_collapsed: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct MetronomePreferences {
    pub bpm: u32,
    pub time_signature: TimeSignature,
    pub audible: bool,
    pub volume: f64,
    pub collapsed: bool,
}

impl Default for MetronomePreferences {
    fn default() -> Self {
        Self {
            bpm: 100,
            time_signature: TimeSignature::FourFour,
            audible: false,
            volume: 0.7,
            collapsed: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct PianoPreferences {
    pub start_midi: i32,
    pub volume: f64,
    pub hold: bool,
    pub collapsed: bool,
}

impl Default for PianoPreferences {
    fn default() -> Self {
        Self {
            start_midi: 36,
            volume: 0.75,
            hold: false,
            collapsed: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct AppSettings {
    pub language: AppLanguage,
    pub note_naming: NoteNaming,
    pub theme: AppTheme,
    pub paper_tint: PaperTint,
    pub reference_pitch_hz: f64,
    pub swipe_enabled: bool,
    pub tap_zones_enabled: bool,
    pub half_page_mode_default: bool,
    pub auto_crop_default: bool,
    pub default_voice_profile: VoiceProfile,
    pub wake_lock_enabled: bool,
    pub reading_mode: ReadingMode,
    pub two_finger_gestures_enabled: bool,
    pub annotation_toolbar_dock: AnnotationToolbarDock,
    pub annotation_tool_state: AnnotationToolState,
    pub library_navigation: LibraryNavigationState,
    pub reader_preferences: ReaderPreferences,
    pub annotation_preferences: AnnotationPreferences,
    pub metronome_preferences: MetronomePreferences,
    pub piano_preferences: PianoPreferences,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            language: AppLanguage::Sv,
            note_naming: NoteNaming::Auto,
            theme: AppTheme::Dark,
            paper_tint: PaperTint::None,
            reference_pitch_hz: 440.0,
            swipe_enabled: true,
            tap_zones_enabled: true,
            half_page_mode_default: false,
            auto_crop_default: true,
            default_voice_profile: VoiceProfile::Bass,
            wake_lock_enabled: true,
            reading_mode: ReadingMode::Page,
            two_finger_gestures_enabled: true,
            annotation_toolbar_dock: AnnotationToolbarDock::Top,
            annotation_tool_state: AnnotationToolState::default(),
            library_navigation: LibraryNavigationState::default(),
            reader_preferences: ReaderPreferences::default(),
            annotation_preferences: AnnotationPreferences::default(),
            metronome_preferences: MetronomePreferences::default(),
            piano_preferences: PianoPreferences::default(),
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ScoreFilter {
    pub query: Option<String>,
    pub favorite_only: Option<bool>,
    pub tag: Option<String>,
    pub setlist_id: Option<String>,
}

pub struct Db {
    conn: Connection,
}

impl Db {
    pub fn default_db_path() -> Result<PathBuf, String> {
        let dir = dirs::data_local_dir()
            .ok_or_else(|| "Unable to determine local application data directory".to_string())?;
        Ok(dir.join("Notl-sare").join("notl-sare.db"))
    }

    pub fn open_default() -> Result<Self, String> {
        let path = Self::default_db_path()?;
        Self::open_at(path)
    }

    pub fn open_at(path: impl AsRef<Path>) -> Result<Self, String> {
        let path = path.as_ref();
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent)
                    .map_err(|e| format!("Failed to create DB directory: {e}"))?;
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    let _ = std::fs::set_permissions(parent, std::fs::Permissions::from_mode(0o700));
                }
            }
        }
        let conn = Connection::open(path).map_err(|e| format!("Failed to open SQLite DB: {e}"))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
        }
        let db = Self { conn };
        db.init_schema()?;
        Ok(db)
    }

    pub fn open_in_memory() -> Result<Self, String> {
        let conn = Connection::open_in_memory()
            .map_err(|e| format!("Failed to open in-memory SQLite DB: {e}"))?;
        let db = Self { conn };
        db.init_schema()?;
        Ok(db)
    }

    fn init_schema(&self) -> Result<(), String> {
        self.conn
            .execute_batch(
                "
                PRAGMA foreign_keys = ON;
                PRAGMA journal_mode = WAL;
                PRAGMA secure_delete = ON;
                PRAGMA busy_timeout = 5000;

                CREATE TABLE IF NOT EXISTS folders (
                    id TEXT PRIMARY KEY,
                    path TEXT UNIQUE NOT NULL,
                    added_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS scores (
                    id TEXT PRIMARY KEY,
                    file_path TEXT UNIQUE NOT NULL,
                    sha256 TEXT NOT NULL,
                    title TEXT NOT NULL,
                    filename TEXT NOT NULL,
                    page_count INTEGER NOT NULL DEFAULT 0,
                    last_page INTEGER NOT NULL DEFAULT 1,
                    last_opened_at TEXT,
                    favorite INTEGER NOT NULL DEFAULT 0,
                    tags_json TEXT NOT NULL DEFAULT '[]',
                    crop_json TEXT,
                    saved_bpm INTEGER,
                    saved_time_signature TEXT,
                    saved_pitch_json TEXT
                );

                CREATE INDEX IF NOT EXISTS idx_scores_sha256 ON scores(sha256);

                CREATE TABLE IF NOT EXISTS annotations (
                    score_id TEXT NOT NULL,
                    page_num INTEGER NOT NULL,
                    data_json TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    PRIMARY KEY (score_id, page_num),
                    FOREIGN KEY(score_id) REFERENCES scores(id) ON DELETE CASCADE
                );

                CREATE TABLE IF NOT EXISTS bookmarks (
                    id TEXT PRIMARY KEY,
                    score_id TEXT NOT NULL,
                    page_num INTEGER NOT NULL,
                    label TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    FOREIGN KEY(score_id) REFERENCES scores(id) ON DELETE CASCADE
                );

                CREATE INDEX IF NOT EXISTS idx_bookmarks_score ON bookmarks(score_id, page_num);

                CREATE TABLE IF NOT EXISTS setlists (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    source_folder_path TEXT,
                    folder_sync_mode TEXT,
                    last_synced_at TEXT
                );

                CREATE TABLE IF NOT EXISTS setlist_items (
                    setlist_id TEXT NOT NULL,
                    score_id TEXT NOT NULL,
                    position INTEGER NOT NULL,
                    PRIMARY KEY (setlist_id, position),
                    FOREIGN KEY(setlist_id) REFERENCES setlists(id) ON DELETE CASCADE,
                    FOREIGN KEY(score_id) REFERENCES scores(id) ON DELETE CASCADE
                );

                CREATE TABLE IF NOT EXISTS settings (
                    key TEXT PRIMARY KEY,
                    value_json TEXT NOT NULL
                );
                ",
            )
            .map_err(|e| format!("Failed to initialize SQLite schema: {e}"))?;

        self.migrate_setlists_folder_columns()?;

        Ok(())
    }

    fn migrate_setlists_folder_columns(&self) -> Result<(), String> {
        let mut stmt = self
            .conn
            .prepare("PRAGMA table_info(setlists)")
            .map_err(|e| format!("Failed to inspect setlists schema: {e}"))?;

        let existing_cols: HashSet<String> = stmt
            .query_map([], |row| row.get::<_, String>(1))
            .map_err(|e| format!("Failed to read setlists schema columns: {e}"))?
            .collect::<Result<HashSet<String>, _>>()
            .map_err(|e| format!("Failed to collect setlists schema columns: {e}"))?;

        for col in ["source_folder_path", "folder_sync_mode", "last_synced_at"] {
            if !existing_cols.contains(col) {
                self.conn
                    .execute(
                        &format!("ALTER TABLE setlists ADD COLUMN {col} TEXT"),
                        [],
                    )
                    .map_err(|e| format!("Failed to migrate setlists.{col}: {e}"))?;
            }
        }

        Ok(())
    }

    pub fn add_folder(&self, path: &str) -> Result<LibraryFolder, String> {
        let norm = normalize_path_str(path);
        if norm.is_empty() {
            return Err("Folder path cannot be empty".to_string());
        }

        // Check existing folder (case-insensitive on Windows to avoid duplicate casing entries)
        let folders = self.list_folders()?;
        if let Some(existing) = folders.into_iter().find(|f| {
            #[cfg(target_os = "windows")]
            {
                f.path.eq_ignore_ascii_case(&norm)
            }
            #[cfg(not(target_os = "windows"))]
            {
                f.path == norm
            }
        }) {
            return Ok(existing);
        }

        let folder = LibraryFolder {
            id: new_id(&norm),
            path: norm,
            added_at: now_iso(),
        };

        self.conn
            .execute(
                "INSERT INTO folders (id, path, added_at) VALUES (?1, ?2, ?3)",
                params![folder.id, folder.path, folder.added_at],
            )
            .map_err(|e| format!("Failed to add library folder: {e}"))?;

        Ok(folder)
    }

    pub fn remove_folder(&self, folder_id: &str) -> Result<(), String> {
        self.conn
            .execute("DELETE FROM folders WHERE id = ?1", params![folder_id])
            .map_err(|e| format!("Failed to remove library folder: {e}"))?;
        Ok(())
    }

    pub fn list_folders(&self) -> Result<Vec<LibraryFolder>, String> {
        let mut stmt = self
            .conn
            .prepare("SELECT id, path, added_at FROM folders ORDER BY added_at ASC, id ASC")
            .map_err(|e| format!("Failed to prepare list_folders query: {e}"))?;

        let rows = stmt
            .query_map([], |row| {
                Ok(LibraryFolder {
                    id: row.get(0)?,
                    path: row.get(1)?,
                    added_at: row.get(2)?,
                })
            })
            .map_err(|e| format!("Failed to query folders: {e}"))?;

        let mut folders = Vec::new();
        for item in rows {
            folders.push(item.map_err(|e| format!("Failed to read folder row: {e}"))?);
        }
        Ok(folders)
    }

    pub fn get_folder(&self, folder_id: &str) -> Result<Option<LibraryFolder>, String> {
        self.conn
            .query_row(
                "SELECT id, path, added_at FROM folders WHERE id = ?1",
                params![folder_id],
                |row| {
                    Ok(LibraryFolder {
                        id: row.get(0)?,
                        path: row.get(1)?,
                        added_at: row.get(2)?,
                    })
                },
            )
            .optional()
            .map_err(|e| format!("Failed to get folder: {e}"))
    }

    pub fn insert_score(&self, score: &ScoreRecord) -> Result<(), String> {
        let tags_json = serde_json::to_string(&score.tags)
            .map_err(|e| format!("Failed to serialize tags: {e}"))?;
        let crop_json = score
            .crop
            .as_ref()
            .map(serde_json::to_string)
            .transpose()
            .map_err(|e| format!("Failed to serialize crop: {e}"))?;
        let saved_time_sig = score
            .saved_time_signature
            .as_ref()
            .map(|t| t.as_str().to_string());
        let saved_pitch_json = score
            .saved_pitch
            .as_ref()
            .map(serde_json::to_string)
            .transpose()
            .map_err(|e| format!("Failed to serialize savedPitch: {e}"))?;

        self.conn
            .execute(
                "INSERT INTO scores (
                    id, file_path, sha256, title, filename,
                    page_count, last_page, last_opened_at, favorite,
                    tags_json, crop_json, saved_bpm, saved_time_signature, saved_pitch_json
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)",
                params![
                    score.id,
                    score.file_path,
                    score.sha256,
                    score.title,
                    score.filename,
                    score.page_count,
                    score.last_page.max(1),
                    score.last_opened_at,
                    if score.favorite { 1i64 } else { 0i64 },
                    tags_json,
                    crop_json,
                    score.saved_bpm,
                    saved_time_sig,
                    saved_pitch_json,
                ],
            )
            .map_err(|e| format!("Failed to insert score: {e}"))?;

        Ok(())
    }

    pub fn get_score(&self, score_id: &str) -> Result<Option<ScoreRecord>, String> {
        self.conn
            .query_row(
                "SELECT id, file_path, sha256, title, filename, page_count, last_page,
                        last_opened_at, favorite, tags_json, crop_json, saved_bpm,
                        saved_time_signature, saved_pitch_json
                 FROM scores WHERE id = ?1",
                params![score_id],
                row_to_score,
            )
            .optional()
            .map_err(|e| format!("Failed to fetch score: {e}"))
    }

    pub fn get_score_by_path(&self, file_path: &str) -> Result<Option<ScoreRecord>, String> {
        let norm = normalize_path_str(file_path);
        #[cfg(target_os = "windows")]
        {
            // Try exact first, then case-insensitive match on Windows NTFS paths
            if let Some(found) = self
                .conn
                .query_row(
                    "SELECT id, file_path, sha256, title, filename, page_count, last_page,
                            last_opened_at, favorite, tags_json, crop_json, saved_bpm,
                            saved_time_signature, saved_pitch_json
                     FROM scores WHERE file_path = ?1",
                    params![norm],
                    row_to_score,
                )
                .optional()
                .map_err(|e| format!("Failed to fetch score by path: {e}"))?
            {
                return Ok(Some(found));
            }
            let all = self.list_all_scores_raw()?;
            Ok(all
                .into_iter()
                .find(|s| s.file_path.eq_ignore_ascii_case(&norm)))
        }

        #[cfg(not(target_os = "windows"))]
        self.conn
            .query_row(
                "SELECT id, file_path, sha256, title, filename, page_count, last_page,
                        last_opened_at, favorite, tags_json, crop_json, saved_bpm,
                        saved_time_signature, saved_pitch_json
                 FROM scores WHERE file_path = ?1",
                params![norm],
                row_to_score,
            )
            .optional()
            .map_err(|e| format!("Failed to fetch score by path: {e}"))
    }

    pub fn find_scores_by_sha256(&self, sha256: &str) -> Result<Vec<ScoreRecord>, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT id, file_path, sha256, title, filename, page_count, last_page,
                        last_opened_at, favorite, tags_json, crop_json, saved_bpm,
                        saved_time_signature, saved_pitch_json
                 FROM scores WHERE sha256 = ?1 ORDER BY last_opened_at DESC, id ASC",
            )
            .map_err(|e| format!("Failed to prepare sha256 query: {e}"))?;

        let rows = stmt
            .query_map(params![sha256], row_to_score)
            .map_err(|e| format!("Failed to query scores by sha256: {e}"))?;

        let mut scores = Vec::new();
        for item in rows {
            scores.push(item.map_err(|e| format!("Failed to read score row: {e}"))?);
        }
        Ok(scores)
    }

    pub fn update_score_path_and_hash(
        &self,
        score_id: &str,
        new_file_path: &str,
        new_filename: &str,
        sha256: &str,
    ) -> Result<ScoreRecord, String> {
        let norm = normalize_path_str(new_file_path);
        let updated = self
            .conn
            .execute(
                "UPDATE scores SET file_path = ?1, filename = ?2, sha256 = ?3 WHERE id = ?4",
                params![norm, new_filename, sha256, score_id],
            )
            .map_err(|e| format!("Failed to update score path: {e}"))?;
        if updated == 0 {
            return Err(format!("Score not found: {score_id}"));
        }
        self.get_score(score_id)?
            .ok_or_else(|| format!("Score not found after update: {score_id}"))
    }

    pub fn update_score_sha256(&self, score_id: &str, sha256: &str) -> Result<(), String> {
        self.conn
            .execute(
                "UPDATE scores SET sha256 = ?1 WHERE id = ?2",
                params![sha256, score_id],
            )
            .map_err(|e| format!("Failed to update score hash: {e}"))?;
        Ok(())
    }

    fn list_all_scores_raw(&self) -> Result<Vec<ScoreRecord>, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT id, file_path, sha256, title, filename, page_count, last_page,
                        last_opened_at, favorite, tags_json, crop_json, saved_bpm,
                        saved_time_signature, saved_pitch_json
                 FROM scores",
            )
            .map_err(|e| format!("Failed to prepare list_scores query: {e}"))?;

        let rows = stmt
            .query_map([], row_to_score)
            .map_err(|e| format!("Failed to query scores: {e}"))?;

        let mut scores = Vec::new();
        for item in rows {
            scores.push(item.map_err(|e| format!("Failed to read score row: {e}"))?);
        }
        Ok(scores)
    }

    pub fn list_scores(&self, filter: Option<&ScoreFilter>) -> Result<Vec<ScoreRecord>, String> {
        let mut scores = if let Some(setlist_id) = filter.and_then(|f| f.setlist_id.as_deref()) {
            if !setlist_id.trim().is_empty() {
                let mut stmt = self
                    .conn
                    .prepare(
                        "SELECT s.id, s.file_path, s.sha256, s.title, s.filename, s.page_count,
                                s.last_page, s.last_opened_at, s.favorite, s.tags_json,
                                s.crop_json, s.saved_bpm, s.saved_time_signature, s.saved_pitch_json
                         FROM scores s
                         INNER JOIN setlist_items si ON si.score_id = s.id
                         WHERE si.setlist_id = ?1
                         ORDER BY si.position ASC",
                    )
                    .map_err(|e| format!("Failed to prepare setlist score query: {e}"))?;

                let rows = stmt
                    .query_map(params![setlist_id], row_to_score)
                    .map_err(|e| format!("Failed to query setlist scores: {e}"))?;

                let mut out = Vec::new();
                for item in rows {
                    out.push(item.map_err(|e| format!("Failed to read score row: {e}"))?);
                }
                out
            } else {
                self.list_all_scores_sorted()?
            }
        } else {
            self.list_all_scores_sorted()?
        };

        if let Some(f) = filter {
            if f.favorite_only == Some(true) {
                scores.retain(|s| s.favorite);
            }
            if let Some(tag) = f.tag.as_deref().map(str::trim).filter(|t| !t.is_empty()) {
                let tag_lc = tag.to_lowercase();
                scores.retain(|s| s.tags.iter().any(|t| t.to_lowercase() == tag_lc));
            }
            if let Some(query) = f.query.as_deref().map(str::trim).filter(|q| !q.is_empty()) {
                let q_lc = query.to_lowercase();
                scores.retain(|s| {
                    s.title.to_lowercase().contains(&q_lc)
                        || s.filename.to_lowercase().contains(&q_lc)
                        || s.tags.iter().any(|t| t.to_lowercase().contains(&q_lc))
                });
            }
        }

        Ok(scores)
    }

    fn list_all_scores_sorted(&self) -> Result<Vec<ScoreRecord>, String> {
        let mut scores = self.list_all_scores_raw()?;
        scores.sort_by(|a, b| match (&b.last_opened_at, &a.last_opened_at) {
            (Some(b_ts), Some(a_ts)) => b_ts
                .cmp(a_ts)
                .then_with(|| a.title.to_lowercase().cmp(&b.title.to_lowercase()))
                .then_with(|| a.id.cmp(&b.id)),
            (Some(_), None) => std::cmp::Ordering::Less,
            (None, Some(_)) => std::cmp::Ordering::Greater,
            (None, None) => a
                .title
                .to_lowercase()
                .cmp(&b.title.to_lowercase())
                .then_with(|| a.id.cmp(&b.id)),
        });
        Ok(scores)
    }

    pub fn update_score_metadata(
        &self,
        score_id: &str,
        patch: ScoreMetadataPatch,
    ) -> Result<ScoreRecord, String> {
        let mut score = self
            .get_score(score_id)?
            .ok_or_else(|| format!("Score not found: {score_id}"))?;

        if let Some(title) = patch.title {
            let trimmed = title.trim().to_string();
            if !trimmed.is_empty() {
                score.title = trimmed;
            }
        }
        if let Some(page_count) = patch.page_count {
            score.page_count = page_count;
        }
        if let Some(last_page) = patch.last_page {
            score.last_page = last_page.max(1);
        }
        if let Some(last_opened_at) = patch.last_opened_at {
            score.last_opened_at = last_opened_at;
        }
        if let Some(favorite) = patch.favorite {
            score.favorite = favorite;
        }
        if let Some(tags) = patch.tags {
            let mut seen = HashSet::new();
            let mut clean_tags = Vec::new();
            for raw in tags {
                let t = raw.trim().to_string();
                if !t.is_empty() && seen.insert(t.to_lowercase()) {
                    clean_tags.push(t);
                }
            }
            score.tags = clean_tags;
        }
        if let Some(crop) = patch.crop {
            score.crop = crop;
        }
        if let Some(saved_bpm) = patch.saved_bpm {
            score.saved_bpm = saved_bpm.map(|bpm| bpm.clamp(30, 240));
        }
        if let Some(saved_time_sig) = patch.saved_time_signature {
            score.saved_time_signature = saved_time_sig;
        }
        if let Some(saved_pitch) = patch.saved_pitch {
            score.saved_pitch = saved_pitch;
        }

        let tags_json = serde_json::to_string(&score.tags)
            .map_err(|e| format!("Failed to serialize tags: {e}"))?;
        let crop_json = score
            .crop
            .as_ref()
            .map(serde_json::to_string)
            .transpose()
            .map_err(|e| format!("Failed to serialize crop: {e}"))?;
        let saved_time_sig = score
            .saved_time_signature
            .as_ref()
            .map(|t| t.as_str().to_string());
        let saved_pitch_json = score
            .saved_pitch
            .as_ref()
            .map(serde_json::to_string)
            .transpose()
            .map_err(|e| format!("Failed to serialize savedPitch: {e}"))?;

        self.conn
            .execute(
                "UPDATE scores SET
                    title = ?1,
                    page_count = ?2,
                    last_page = ?3,
                    last_opened_at = ?4,
                    favorite = ?5,
                    tags_json = ?6,
                    crop_json = ?7,
                    saved_bpm = ?8,
                    saved_time_signature = ?9,
                    saved_pitch_json = ?10
                 WHERE id = ?11",
                params![
                    score.title,
                    score.page_count,
                    score.last_page,
                    score.last_opened_at,
                    if score.favorite { 1i64 } else { 0i64 },
                    tags_json,
                    crop_json,
                    score.saved_bpm,
                    saved_time_sig,
                    saved_pitch_json,
                    score.id,
                ],
            )
            .map_err(|e| format!("Failed to update score metadata: {e}"))?;

        Ok(score)
    }

    pub fn delete_score_record(&self, score_id: &str) -> Result<(), String> {
        self.conn
            .execute("DELETE FROM scores WHERE id = ?1", params![score_id])
            .map_err(|e| format!("Failed to delete score record: {e}"))?;
        Ok(())
    }

    pub fn list_bookmarks(&self, score_id: &str) -> Result<Vec<Bookmark>, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT id, score_id, page_num, label, created_at
                 FROM bookmarks
                 WHERE score_id = ?1
                 ORDER BY page_num ASC, created_at ASC, id ASC",
            )
            .map_err(|e| format!("Failed to prepare list_bookmarks query: {e}"))?;

        let rows = stmt
            .query_map(params![score_id], |row| {
                Ok(Bookmark {
                    id: row.get(0)?,
                    score_id: row.get(1)?,
                    page_num: row.get(2)?,
                    label: row.get(3)?,
                    created_at: row.get(4)?,
                })
            })
            .map_err(|e| format!("Failed to query bookmarks: {e}"))?;

        let mut bookmarks = Vec::new();
        for item in rows {
            bookmarks.push(item.map_err(|e| format!("Failed to read bookmark row: {e}"))?);
        }
        Ok(bookmarks)
    }

    pub fn upsert_bookmark(&self, input: UpsertBookmarkInput) -> Result<Bookmark, String> {
        let page_num = input.page_num.max(1);
        let label = input.label.trim().to_string();

        if let Some(existing_id) = input.id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            let existing: Option<Bookmark> = self
                .conn
                .query_row(
                    "SELECT id, score_id, page_num, label, created_at FROM bookmarks WHERE id = ?1",
                    params![existing_id],
                    |row| {
                        Ok(Bookmark {
                            id: row.get(0)?,
                            score_id: row.get(1)?,
                            page_num: row.get(2)?,
                            label: row.get(3)?,
                            created_at: row.get(4)?,
                        })
                    },
                )
                .optional()
                .map_err(|e| format!("Failed to check bookmark: {e}"))?;

            if let Some(mut bm) = existing {
                if bm.score_id != input.score_id {
                    return Err("Bookmark does not belong to the specified score".to_string());
                }
                let updated = self
                    .conn
                    .execute(
                        "UPDATE bookmarks SET page_num = ?1, label = ?2 WHERE id = ?3 AND score_id = ?4",
                        params![page_num, label, existing_id, input.score_id],
                    )
                    .map_err(|e| format!("Failed to update bookmark: {e}"))?;
                if updated == 0 {
                    return Err("Bookmark not found for score".to_string());
                }
                bm.page_num = page_num;
                bm.label = label;
                return Ok(bm);
            }

            let bm = Bookmark {
                id: existing_id.to_string(),
                score_id: input.score_id,
                page_num,
                label,
                created_at: now_iso(),
            };
            self.conn
                .execute(
                    "INSERT INTO bookmarks (id, score_id, page_num, label, created_at)
                     VALUES (?1, ?2, ?3, ?4, ?5)",
                    params![bm.id, bm.score_id, bm.page_num, bm.label, bm.created_at],
                )
                .map_err(|e| format!("Failed to insert bookmark: {e}"))?;
            return Ok(bm);
        }

        let bm = Bookmark {
            id: new_id(&format!("{}:{}", input.score_id, page_num)),
            score_id: input.score_id,
            page_num,
            label,
            created_at: now_iso(),
        };
        self.conn
            .execute(
                "INSERT INTO bookmarks (id, score_id, page_num, label, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![bm.id, bm.score_id, bm.page_num, bm.label, bm.created_at],
            )
            .map_err(|e| format!("Failed to insert bookmark: {e}"))?;

        Ok(bm)
    }

    pub fn delete_bookmark(&self, bookmark_id: &str) -> Result<(), String> {
        self.conn
            .execute("DELETE FROM bookmarks WHERE id = ?1", params![bookmark_id])
            .map_err(|e| format!("Failed to delete bookmark: {e}"))?;
        Ok(())
    }

    pub fn list_setlists(&self) -> Result<Vec<Setlist>, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT id, name, created_at, source_folder_path, folder_sync_mode, last_synced_at
                 FROM setlists ORDER BY created_at ASC, id ASC",
            )
            .map_err(|e| format!("Failed to prepare list_setlists query: {e}"))?;

        let rows = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, Option<String>>(3)?,
                    row.get::<_, Option<String>>(4)?,
                    row.get::<_, Option<String>>(5)?,
                ))
            })
            .map_err(|e| format!("Failed to query setlists: {e}"))?;

        let mut setlists = Vec::new();
        for item in rows {
            let (id, name, created_at, source_folder_path, folder_sync_mode_raw, last_synced_at) =
                item.map_err(|e| format!("Failed to read setlist row: {e}"))?;
            let items = self.list_setlist_items(&id)?;
            let folder_sync_mode = folder_sync_mode_raw
                .as_deref()
                .and_then(FolderSyncMode::from_str_opt);
            setlists.push(Setlist {
                id,
                name,
                created_at,
                items,
                source_folder_path,
                folder_sync_mode,
                last_synced_at,
            });
        }
        Ok(setlists)
    }

    fn list_setlist_items(&self, setlist_id: &str) -> Result<Vec<SetlistItem>, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT score_id, position FROM setlist_items
                 WHERE setlist_id = ?1 ORDER BY position ASC",
            )
            .map_err(|e| format!("Failed to prepare setlist_items query: {e}"))?;

        let rows = stmt
            .query_map(params![setlist_id], |row| {
                Ok(SetlistItem {
                    score_id: row.get(0)?,
                    position: row.get(1)?,
                })
            })
            .map_err(|e| format!("Failed to query setlist_items: {e}"))?;

        let mut items = Vec::new();
        for item in rows {
            items.push(item.map_err(|e| format!("Failed to read setlist_item row: {e}"))?);
        }
        Ok(items)
    }

    pub fn get_setlist(&self, setlist_id: &str) -> Result<Option<Setlist>, String> {
        let row = self
            .conn
            .query_row(
                "SELECT id, name, created_at, source_folder_path, folder_sync_mode, last_synced_at
                 FROM setlists WHERE id = ?1",
                params![setlist_id],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, Option<String>>(3)?,
                        r.get::<_, Option<String>>(4)?,
                        r.get::<_, Option<String>>(5)?,
                    ))
                },
            )
            .optional()
            .map_err(|e| format!("Failed to fetch setlist: {e}"))?;

        match row {
            Some((id, name, created_at, source_folder_path, folder_sync_mode_raw, last_synced_at)) => {
                let items = self.list_setlist_items(&id)?;
                let folder_sync_mode = folder_sync_mode_raw
                    .as_deref()
                    .and_then(FolderSyncMode::from_str_opt);
                Ok(Some(Setlist {
                    id,
                    name,
                    created_at,
                    items,
                    source_folder_path,
                    folder_sync_mode,
                    last_synced_at,
                }))
            }
            None => Ok(None),
        }
    }

    pub fn create_setlist(&self, name: &str) -> Result<Setlist, String> {
        self.create_setlist_with_folder(name, None, None, None)
    }

    pub fn create_setlist_with_folder(
        &self,
        name: &str,
        source_folder_path: Option<&str>,
        folder_sync_mode: Option<FolderSyncMode>,
        last_synced_at: Option<&str>,
    ) -> Result<Setlist, String> {
        let clean = name.trim().to_string();
        if clean.is_empty() {
            return Err("Setlist name cannot be empty".to_string());
        }
        let clean_folder = source_folder_path
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);
        let clean_synced = last_synced_at
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);

        let setlist = Setlist {
            id: new_id(&clean),
            name: clean,
            created_at: now_iso(),
            items: Vec::new(),
            source_folder_path: clean_folder,
            folder_sync_mode,
            last_synced_at: clean_synced,
        };
        self.conn
            .execute(
                "INSERT INTO setlists (id, name, created_at, source_folder_path, folder_sync_mode, last_synced_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![
                    setlist.id,
                    setlist.name,
                    setlist.created_at,
                    setlist.source_folder_path,
                    setlist.folder_sync_mode.map(|m| m.as_str()),
                    setlist.last_synced_at,
                ],
            )
            .map_err(|e| format!("Failed to create setlist: {e}"))?;
        Ok(setlist)
    }

    pub fn set_setlist_sync_timestamp(
        &self,
        setlist_id: &str,
        last_synced_at: &str,
    ) -> Result<Setlist, String> {
        let updated = self
            .conn
            .execute(
                "UPDATE setlists SET last_synced_at = ?1 WHERE id = ?2",
                params![last_synced_at, setlist_id],
            )
            .map_err(|e| format!("Failed to update setlist sync timestamp: {e}"))?;
        if updated == 0 {
            return Err(format!("Setlist not found: {setlist_id}"));
        }
        self.get_setlist(setlist_id)?
            .ok_or_else(|| format!("Setlist not found: {setlist_id}"))
    }

    pub fn append_new_setlist_items_and_timestamp(
        &self,
        setlist_id: &str,
        candidate_score_ids: &[String],
        last_synced_at: &str,
    ) -> Result<Setlist, String> {
        let current = self
            .get_setlist(setlist_id)?
            .ok_or_else(|| format!("Setlist not found: {setlist_id}"))?;

        let mut existing_ids: HashSet<String> =
            current.items.iter().map(|i| i.score_id.clone()).collect();
        let mut next_pos = current
            .items
            .iter()
            .map(|i| i.position)
            .max()
            .unwrap_or(-1)
            + 1;

        let tx = self
            .conn
            .unchecked_transaction()
            .map_err(|e| format!("Failed to start transaction: {e}"))?;

        for score_id in candidate_score_ids {
            if existing_ids.insert(score_id.clone()) {
                tx.execute(
                    "INSERT INTO setlist_items (setlist_id, score_id, position) VALUES (?1, ?2, ?3)",
                    params![setlist_id, score_id, next_pos],
                )
                .map_err(|e| format!("Failed to append synced setlist item: {e}"))?;
                next_pos += 1;
            }
        }

        tx.execute(
            "UPDATE setlists SET last_synced_at = ?1 WHERE id = ?2",
            params![last_synced_at, setlist_id],
        )
        .map_err(|e| format!("Failed to update setlist sync timestamp: {e}"))?;

        tx.commit()
            .map_err(|e| format!("Failed to commit synced setlist items: {e}"))?;

        self.get_setlist(setlist_id)?
            .ok_or_else(|| format!("Setlist not found: {setlist_id}"))
    }

    pub fn rename_setlist(&self, setlist_id: &str, name: &str) -> Result<Setlist, String> {
        let clean = name.trim().to_string();
        if clean.is_empty() {
            return Err("Setlist name cannot be empty".to_string());
        }
        let updated = self
            .conn
            .execute(
                "UPDATE setlists SET name = ?1 WHERE id = ?2",
                params![clean, setlist_id],
            )
            .map_err(|e| format!("Failed to rename setlist: {e}"))?;
        if updated == 0 {
            return Err(format!("Setlist not found: {setlist_id}"));
        }
        self.get_setlist(setlist_id)?
            .ok_or_else(|| format!("Setlist not found: {setlist_id}"))
    }

    pub fn delete_setlist(&self, setlist_id: &str) -> Result<(), String> {
        self.conn
            .execute("DELETE FROM setlists WHERE id = ?1", params![setlist_id])
            .map_err(|e| format!("Failed to delete setlist: {e}"))?;
        Ok(())
    }

    pub fn set_setlist_items(
        &self,
        setlist_id: &str,
        mut items: Vec<SetlistItem>,
    ) -> Result<Setlist, String> {
        if self.get_setlist(setlist_id)?.is_none() {
            return Err(format!("Setlist not found: {setlist_id}"));
        }

        items.sort_by_key(|i| i.position);

        let tx = self
            .conn
            .unchecked_transaction()
            .map_err(|e| format!("Failed to start transaction: {e}"))?;

        tx.execute(
            "DELETE FROM setlist_items WHERE setlist_id = ?1",
            params![setlist_id],
        )
        .map_err(|e| format!("Failed to clear setlist items: {e}"))?;

        let mut used_positions = HashSet::new();
        let mut normalized_items = Vec::with_capacity(items.len());

        for (idx, item) in items.into_iter().enumerate() {
            let pos = if used_positions.insert(item.position) {
                item.position
            } else {
                let mut candidate = idx as i32;
                while !used_positions.insert(candidate) {
                    candidate += 1;
                }
                candidate
            };
            tx.execute(
                "INSERT INTO setlist_items (setlist_id, score_id, position) VALUES (?1, ?2, ?3)",
                params![setlist_id, item.score_id, pos],
            )
            .map_err(|e| format!("Failed to insert setlist item: {e}"))?;
            normalized_items.push(SetlistItem {
                score_id: item.score_id,
                position: pos,
            });
        }

        tx.commit()
            .map_err(|e| format!("Failed to commit setlist items: {e}"))?;

        self.get_setlist(setlist_id)?
            .ok_or_else(|| format!("Setlist not found: {setlist_id}"))
    }

    pub fn get_page_annotations(
        &self,
        score_id: &str,
        page_num: u32,
    ) -> Result<PageAnnotations, String> {
        let row: Option<(String, String)> = self
            .conn
            .query_row(
                "SELECT data_json, updated_at FROM annotations WHERE score_id = ?1 AND page_num = ?2",
                params![score_id, page_num],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(|e| format!("Failed to get page annotations: {e}"))?;

        match row {
            Some((data_json, updated_at)) => {
                let payload: StoredPageAnnotationPayload = serde_json::from_str(&data_json)
                    .map_err(|e| format!("Failed to parse page annotations JSON: {e}"))?;
                let layers = if payload.layers.is_empty() {
                    PageAnnotations::empty_default(score_id, page_num).layers
                } else {
                    payload.layers
                };
                Ok(PageAnnotations {
                    score_id: score_id.to_string(),
                    page_num,
                    layers,
                    items: payload.items,
                    updated_at,
                })
            }
            None => Ok(PageAnnotations::empty_default(score_id, page_num)),
        }
    }

    pub fn get_score_annotations(&self, score_id: &str) -> Result<Vec<PageAnnotations>, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT page_num, data_json, updated_at
                 FROM annotations
                 WHERE score_id = ?1
                 ORDER BY page_num ASC",
            )
            .map_err(|e| format!("Failed to prepare get_score_annotations query: {e}"))?;

        let rows = stmt
            .query_map(params![score_id], |row| {
                Ok((
                    row.get::<_, u32>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            })
            .map_err(|e| format!("Failed to query score annotations: {e}"))?;

        let mut pages = Vec::new();
        for item in rows {
            let (page_num, data_json, updated_at) =
                item.map_err(|e| format!("Failed to read annotation row: {e}"))?;
            let payload: StoredPageAnnotationPayload = serde_json::from_str(&data_json)
                .map_err(|e| format!("Failed to parse page annotations JSON: {e}"))?;
            let layers = if payload.layers.is_empty() {
                PageAnnotations::empty_default(score_id, page_num).layers
            } else {
                payload.layers
            };
            pages.push(PageAnnotations {
                score_id: score_id.to_string(),
                page_num,
                layers,
                items: payload.items,
                updated_at,
            });
        }

        Ok(pages)
    }

    pub fn save_page_annotations(
        &self,
        mut annotations: PageAnnotations,
    ) -> Result<PageAnnotations, String> {
        let layers = if annotations.layers.is_empty() {
            PageAnnotations::empty_default(&annotations.score_id, annotations.page_num).layers
        } else {
            annotations.layers
        };
        validate_annotation_payload(&layers, &annotations.items)?;
        canonicalize_annotation_items(&mut annotations.items);
        let payload = StoredPageAnnotationPayload {
            layers: layers.clone(),
            items: annotations.items.clone(),
        };
        let data_json = serde_json::to_string(&payload)
            .map_err(|e| format!("Failed to serialize page annotations: {e}"))?;
        let updated_at = now_iso();

        self.conn
            .execute(
                "INSERT INTO annotations (score_id, page_num, data_json, updated_at)
                 VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(score_id, page_num) DO UPDATE SET
                    data_json = excluded.data_json,
                    updated_at = excluded.updated_at",
                params![
                    annotations.score_id,
                    annotations.page_num,
                    data_json,
                    updated_at
                ],
            )
            .map_err(|e| format!("Failed to save page annotations: {e}"))?;

        Ok(PageAnnotations {
            score_id: annotations.score_id,
            page_num: annotations.page_num,
            layers,
            items: annotations.items,
            updated_at,
        })
    }

    pub fn clear_page_annotations(&self, score_id: &str, page_num: u32) -> Result<(), String> {
        self.conn
            .execute(
                "DELETE FROM annotations WHERE score_id = ?1 AND page_num = ?2",
                params![score_id, page_num],
            )
            .map_err(|e| format!("Failed to clear page annotations: {e}"))?;
        Ok(())
    }

    pub fn get_settings(&self) -> Result<AppSettings, String> {
        let row: Option<String> = self
            .conn
            .query_row(
                "SELECT value_json FROM settings WHERE key = 'app_settings'",
                [],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| format!("Failed to read settings: {e}"))?;

        match row {
            Some(json) => {
                let settings = parse_settings_json_tolerant(&json)?;
                Ok(sanitize_settings(settings))
            }
            None => Ok(AppSettings::default()),
        }
    }

    pub fn save_settings(&self, settings: AppSettings) -> Result<AppSettings, String> {
        let settings = sanitize_settings(settings);
        let value_json = serde_json::to_string(&settings)
            .map_err(|e| format!("Failed to serialize settings: {e}"))?;

        self.conn
            .execute(
                "INSERT INTO settings (key, value_json) VALUES ('app_settings', ?1)
                 ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json",
                params![value_json],
            )
            .map_err(|e| format!("Failed to save settings: {e}"))?;

        Ok(settings)
    }
}

const MAX_ANNOTATION_LAYERS: usize = 32;
const MAX_ANNOTATION_ITEMS: usize = 5_000;
const MAX_STROKE_POINTS: usize = 20_000;
const MAX_ANNOTATION_TEXT_CHARS: usize = 4_096;

fn is_valid_css_color(raw: &str) -> bool {
    let s = raw.trim();
    if s.is_empty() || s.len() > 64 {
        return false;
    }
    if let Some(hex) = s.strip_prefix('#') {
        return matches!(hex.len(), 3 | 6 | 8) && hex.bytes().all(|b| b.is_ascii_hexdigit());
    }
    if let Some(inner) = s.strip_prefix("rgb(").and_then(|v| v.strip_suffix(')')) {
        let parts: Vec<&str> = inner.split(',').collect();
        if parts.len() != 3 {
            return false;
        }
        return parts
            .iter()
            .all(|p| p.trim().parse::<u8>().is_ok());
    }
    if let Some(inner) = s.strip_prefix("rgba(").and_then(|v| v.strip_suffix(')')) {
        let parts: Vec<&str> = inner.split(',').collect();
        if parts.len() != 4 {
            return false;
        }
        let rgb_ok = parts[..3].iter().all(|p| p.trim().parse::<u8>().is_ok());
        let alpha_ok = parts[3]
            .trim()
            .parse::<f64>()
            .map(|a| a.is_finite() && (0.0..=1.0).contains(&a))
            .unwrap_or(false);
        return rgb_ok && alpha_ok;
    }
    false
}

fn validate_point(pt: &NormalizedPoint) -> Result<(), String> {
    if !pt.x.is_finite() || !pt.y.is_finite() {
        return Err("Annotation coordinates must be finite".to_string());
    }
    Ok(())
}

fn validate_optional_opacity(opacity: Option<f64>, label: &str) -> Result<(), String> {
    if let Some(op) = opacity {
        if !op.is_finite() || !(0.0..=1.0).contains(&op) {
            return Err(format!("Invalid {label} opacity"));
        }
    }
    Ok(())
}

fn canonicalize_optional_opacity(opacity: Option<f64>) -> Option<f64> {
    opacity.map(|op| if op == 0.0 { 0.0 } else { op })
}

fn canonicalize_annotation_items(items: &mut [AnnotationItem]) {
    for item in items {
        match item {
            AnnotationItem::Stroke(s) => s.opacity = canonicalize_optional_opacity(s.opacity),
            AnnotationItem::Shape(s) => s.opacity = canonicalize_optional_opacity(s.opacity),
            AnnotationItem::Stamp(s) => s.opacity = canonicalize_optional_opacity(s.opacity),
            AnnotationItem::Text(s) => s.opacity = canonicalize_optional_opacity(s.opacity),
        }
    }
}

fn validate_annotation_payload(
    layers: &[AnnotationLayer],
    items: &[AnnotationItem],
) -> Result<(), String> {
    if layers.len() > MAX_ANNOTATION_LAYERS {
        return Err("Too many annotation layers".to_string());
    }
    if items.len() > MAX_ANNOTATION_ITEMS {
        return Err("Too many annotation items on page".to_string());
    }
    for layer in layers {
        if layer.id.trim().is_empty() || layer.id.len() > 128 {
            return Err("Invalid annotation layer id".to_string());
        }
        if layer.name.chars().count() > 256 {
            return Err("Annotation layer name too long".to_string());
        }
    }

    for item in items {
        match item {
            AnnotationItem::Stroke(stroke) => {
                if stroke.id.trim().is_empty() || stroke.id.len() > 128 {
                    return Err("Invalid stroke id".to_string());
                }
                if stroke.points.len() > MAX_STROKE_POINTS {
                    return Err("Stroke exceeds maximum point count".to_string());
                }
                if !is_valid_css_color(&stroke.color) {
                    return Err("Invalid stroke color".to_string());
                }
                if !stroke.width.is_finite() || stroke.width <= 0.0 || stroke.width > 1.0 {
                    return Err("Invalid stroke width".to_string());
                }
                validate_optional_opacity(stroke.opacity, "stroke")?;
                for pt in &stroke.points {
                    if !pt.x.is_finite()
                        || !pt.y.is_finite()
                        || pt.p.map(|p| !p.is_finite()).unwrap_or(false)
                    {
                        return Err("Stroke coordinates must be finite".to_string());
                    }
                }
            }
            AnnotationItem::Shape(shape) => {
                if shape.id.trim().is_empty() || shape.id.len() > 128 {
                    return Err("Invalid shape id".to_string());
                }
                if !is_valid_css_color(&shape.color) {
                    return Err("Invalid shape color".to_string());
                }
                if !shape.width.is_finite() || shape.width <= 0.0 || shape.width > 1.0 {
                    return Err("Invalid shape width".to_string());
                }
                validate_optional_opacity(shape.opacity, "shape")?;
                validate_point(&shape.start)?;
                validate_point(&shape.end)?;
                if let Some(ctrl) = &shape.control {
                    validate_point(ctrl)?;
                }
            }
            AnnotationItem::Stamp(stamp) => {
                if stamp.id.trim().is_empty() || stamp.id.len() > 128 {
                    return Err("Invalid stamp id".to_string());
                }
                if !is_valid_css_color(&stamp.color) {
                    return Err("Invalid stamp color".to_string());
                }
                validate_point(&stamp.position)?;
                if !stamp.scale.is_finite() || stamp.scale <= 0.0 || stamp.scale > 20.0 {
                    return Err("Invalid stamp scale".to_string());
                }
                if stamp.rotation.map(|r| !r.is_finite()).unwrap_or(false) {
                    return Err("Invalid stamp rotation".to_string());
                }
                validate_optional_opacity(stamp.opacity, "stamp")?;
            }
            AnnotationItem::Text(text) => {
                if text.id.trim().is_empty() || text.id.len() > 128 {
                    return Err("Invalid text annotation id".to_string());
                }
                if text.text.chars().count() > MAX_ANNOTATION_TEXT_CHARS {
                    return Err("Text annotation exceeds maximum length".to_string());
                }
                if !is_valid_css_color(&text.color) {
                    return Err("Invalid text color".to_string());
                }
                if let Some(bg) = &text.bg_color {
                    if !is_valid_css_color(bg) {
                        return Err("Invalid text background color".to_string());
                    }
                }
                validate_point(&text.position)?;
                if !text.font_size.is_finite()
                    || text.font_size <= 0.0
                    || text.font_size > 1.0
                {
                    return Err("Invalid text font size".to_string());
                }
                validate_optional_opacity(text.opacity, "text")?;
            }
        }
    }

    Ok(())
}

fn clamp_reference_pitch(hz: f64) -> f64 {
    if hz.is_finite() {
        hz.clamp(438.0, 444.0)
    } else {
        440.0
    }
}

fn clamp_tool_opacity(opacity: f64, fallback: f64) -> f64 {
    if opacity.is_finite() {
        opacity.clamp(0.1, 1.0)
    } else {
        fallback
    }
}

fn sanitize_tool_color(color: String, fallback: &str) -> String {
    let trimmed = color.trim();
    if is_valid_css_color(trimmed) {
        trimmed.to_string()
    } else {
        fallback.to_string()
    }
}

fn sanitize_filter_strings(values: Vec<String>) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for raw in values {
        let trimmed: String = raw.trim().chars().take(512).collect();
        if !trimmed.is_empty() && seen.insert(trimmed.clone()) {
            out.push(trimmed);
            if out.len() >= 100 {
                break;
            }
        }
    }
    out
}

fn sanitize_settings(mut settings: AppSettings) -> AppSettings {
    settings.reference_pitch_hz = clamp_reference_pitch(settings.reference_pitch_hz);
    let defaults = AnnotationToolState::default();
    let ts = &mut settings.annotation_tool_state;
    ts.highlighter_color = sanitize_tool_color(
        std::mem::take(&mut ts.highlighter_color),
        &defaults.highlighter_color,
    );
    ts.highlighter_opacity =
        clamp_tool_opacity(ts.highlighter_opacity, defaults.highlighter_opacity);
    ts.pen_color = sanitize_tool_color(std::mem::take(&mut ts.pen_color), &defaults.pen_color);
    ts.pen_opacity = clamp_tool_opacity(ts.pen_opacity, defaults.pen_opacity);
    ts.shape_color =
        sanitize_tool_color(std::mem::take(&mut ts.shape_color), &defaults.shape_color);
    ts.shape_opacity = clamp_tool_opacity(ts.shape_opacity, defaults.shape_opacity);
    ts.stamp_color =
        sanitize_tool_color(std::mem::take(&mut ts.stamp_color), &defaults.stamp_color);
    ts.stamp_opacity = clamp_tool_opacity(ts.stamp_opacity, defaults.stamp_opacity);
    ts.text_color =
        sanitize_tool_color(std::mem::take(&mut ts.text_color), &defaults.text_color);
    ts.text_opacity = clamp_tool_opacity(ts.text_opacity, defaults.text_opacity);

    let nav = &mut settings.library_navigation;
    nav.search_query = nav.search_query.chars().take(200).collect();
    nav.selected_setlist_id = nav.selected_setlist_id.take().and_then(|id| {
        let clean: String = id.trim().chars().take(128).collect();
        if clean.is_empty() {
            None
        } else {
            Some(clean)
        }
    });
    nav.library_filters.tags =
        sanitize_filter_strings(std::mem::take(&mut nav.library_filters.tags));
    nav.library_filters.folders =
        sanitize_filter_strings(std::mem::take(&mut nav.library_filters.folders));
    nav.setlist_item_filters.tags =
        sanitize_filter_strings(std::mem::take(&mut nav.setlist_item_filters.tags));

    let rp = &mut settings.reader_preferences;
    rp.zoom_scale = if rp.zoom_scale.is_finite() {
        rp.zoom_scale.clamp(1.0, 4.0)
    } else {
        1.0
    };

    let ap = &mut settings.annotation_preferences;
    let layer_clean: String = ap.active_layer_id.trim().chars().take(128).collect();
    ap.active_layer_id = if layer_clean.is_empty() {
        "default".to_string()
    } else {
        layer_clean
    };

    let mp = &mut settings.metronome_preferences;
    mp.bpm = mp.bpm.clamp(30, 240);
    mp.volume = if mp.volume.is_finite() {
        mp.volume.clamp(0.0, 1.0)
    } else {
        0.7
    };

    let pp = &mut settings.piano_preferences;
    pp.start_midi = pp.start_midi.clamp(24, 72);
    pp.volume = if pp.volume.is_finite() {
        pp.volume.clamp(0.0, 1.0)
    } else {
        0.75
    };

    settings
}

fn deserialize_field<T: serde::de::DeserializeOwned>(
    map: &serde_json::Map<String, serde_json::Value>,
    key: &str,
    default: T,
) -> T {
    match map.get(key) {
        Some(val) if !val.is_null() => serde_json::from_value::<T>(val.clone()).unwrap_or(default),
        _ => default,
    }
}

fn deserialize_string_vec_tolerant(
    map: &serde_json::Map<String, serde_json::Value>,
    key: &str,
) -> Vec<String> {
    let Some(arr) = map.get(key).and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    arr.iter()
        .filter_map(|v| v.as_str().map(|s| s.to_string()))
        .collect()
}

fn parse_library_navigation_tolerant(val: &serde_json::Value) -> LibraryNavigationState {
    let defaults = LibraryNavigationState::default();
    let Some(map) = val.as_object() else {
        return defaults;
    };

    let library_sort = match map.get("librarySort").and_then(|v| v.as_object()) {
        Some(sm) => LibrarySortConfig {
            field: deserialize_field(sm, "field", defaults.library_sort.field),
            dir: deserialize_field(sm, "dir", defaults.library_sort.dir),
        },
        None => defaults.library_sort,
    };

    let library_filters = match map.get("libraryFilters").and_then(|v| v.as_object()) {
        Some(fm) => LibraryScoreFilters {
            favorites: deserialize_field(fm, "favorites", defaults.library_filters.favorites),
            recent: deserialize_field(fm, "recent", defaults.library_filters.recent),
            has_pitch: deserialize_field(fm, "hasPitch", defaults.library_filters.has_pitch),
            has_bpm: deserialize_field(fm, "hasBpm", defaults.library_filters.has_bpm),
            tags: deserialize_string_vec_tolerant(fm, "tags"),
            folders: deserialize_string_vec_tolerant(fm, "folders"),
        },
        None => defaults.library_filters,
    };

    let setlist_sort = match map.get("setlistSort").and_then(|v| v.as_object()) {
        Some(sm) => SetlistSortConfig {
            field: deserialize_field(sm, "field", defaults.setlist_sort.field),
            dir: deserialize_field(sm, "dir", defaults.setlist_sort.dir),
        },
        None => defaults.setlist_sort,
    };

    let setlist_filters = match map.get("setlistFilters").and_then(|v| v.as_object()) {
        Some(fm) => SetlistFilters {
            source: deserialize_field(fm, "source", defaults.setlist_filters.source),
            emptiness: deserialize_field(fm, "emptiness", defaults.setlist_filters.emptiness),
        },
        None => defaults.setlist_filters,
    };

    let setlist_item_sort = match map.get("setlistItemSort").and_then(|v| v.as_object()) {
        Some(sm) => SetlistItemSortConfig {
            field: deserialize_field(sm, "field", defaults.setlist_item_sort.field),
            dir: deserialize_field(sm, "dir", defaults.setlist_item_sort.dir),
        },
        None => defaults.setlist_item_sort,
    };

    let setlist_item_filters = match map.get("setlistItemFilters").and_then(|v| v.as_object()) {
        Some(fm) => SetlistItemFilters {
            favorites: deserialize_field(fm, "favorites", defaults.setlist_item_filters.favorites),
            has_pitch: deserialize_field(fm, "hasPitch", defaults.setlist_item_filters.has_pitch),
            has_bpm: deserialize_field(fm, "hasBpm", defaults.setlist_item_filters.has_bpm),
            tags: deserialize_string_vec_tolerant(fm, "tags"),
        },
        None => defaults.setlist_item_filters,
    };

    let selected_setlist_id = match map.get("selectedSetlistId") {
        Some(serde_json::Value::String(s)) => Some(s.clone()),
        _ => None,
    };

    LibraryNavigationState {
        active_tab: deserialize_field(map, "activeTab", defaults.active_tab),
        selected_setlist_id,
        search_query: deserialize_field(map, "searchQuery", defaults.search_query),
        library_sort,
        library_filters,
        setlist_sort,
        setlist_filters,
        setlist_item_sort,
        setlist_item_filters,
    }
}

fn parse_reader_preferences_tolerant(val: &serde_json::Value) -> ReaderPreferences {
    let defaults = ReaderPreferences::default();
    let Some(map) = val.as_object() else {
        return defaults;
    };
    let half_page_mode = match map.get("halfPageMode") {
        Some(serde_json::Value::Bool(b)) => Some(*b),
        _ => None,
    };
    ReaderPreferences {
        zoom_scale: deserialize_field(map, "zoomScale", defaults.zoom_scale),
        half_page_mode,
    }
}

fn parse_annotation_preferences_tolerant(val: &serde_json::Value) -> AnnotationPreferences {
    let defaults = AnnotationPreferences::default();
    let Some(map) = val.as_object() else {
        return defaults;
    };
    AnnotationPreferences {
        show_all_annotations: deserialize_field(
            map,
            "showAllAnnotations",
            defaults.show_all_annotations,
        ),
        active_layer_id: deserialize_field(map, "activeLayerId", defaults.active_layer_id),
        toolbar_collapsed: deserialize_field(map, "toolbarCollapsed", defaults.toolbar_collapsed),
    }
}

fn parse_metronome_preferences_tolerant(val: &serde_json::Value) -> MetronomePreferences {
    let defaults = MetronomePreferences::default();
    let Some(map) = val.as_object() else {
        return defaults;
    };
    let bpm = match map.get("bpm").and_then(|v| v.as_f64()) {
        Some(n) if n.is_finite() => n.round().clamp(30.0, 240.0) as u32,
        _ => defaults.bpm,
    };
    MetronomePreferences {
        bpm,
        time_signature: deserialize_field(map, "timeSignature", defaults.time_signature),
        audible: deserialize_field(map, "audible", defaults.audible),
        volume: deserialize_field(map, "volume", defaults.volume),
        collapsed: deserialize_field(map, "collapsed", defaults.collapsed),
    }
}

fn parse_piano_preferences_tolerant(val: &serde_json::Value) -> PianoPreferences {
    let defaults = PianoPreferences::default();
    let Some(map) = val.as_object() else {
        return defaults;
    };
    let start_midi = match map.get("startMidi").and_then(|v| v.as_f64()) {
        Some(n) if n.is_finite() => n.round().clamp(24.0, 72.0) as i32,
        _ => defaults.start_midi,
    };
    PianoPreferences {
        start_midi,
        volume: deserialize_field(map, "volume", defaults.volume),
        hold: deserialize_field(map, "hold", defaults.hold),
        collapsed: deserialize_field(map, "collapsed", defaults.collapsed),
    }
}

fn parse_annotation_tool_state_tolerant(val: &serde_json::Value) -> AnnotationToolState {
    let defaults = AnnotationToolState::default();
    let Some(map) = val.as_object() else {
        return defaults;
    };
    AnnotationToolState {
        tool: deserialize_field(map, "tool", defaults.tool),
        highlighter_color: deserialize_field(map, "highlighterColor", defaults.highlighter_color),
        highlighter_size: deserialize_field(map, "highlighterSize", defaults.highlighter_size),
        highlighter_opacity: deserialize_field(
            map,
            "highlighterOpacity",
            defaults.highlighter_opacity,
        ),
        pen_color: deserialize_field(map, "penColor", defaults.pen_color),
        pen_size: deserialize_field(map, "penSize", defaults.pen_size),
        pen_opacity: deserialize_field(map, "penOpacity", defaults.pen_opacity),
        shape_type: deserialize_field(map, "shapeType", defaults.shape_type),
        shape_color: deserialize_field(map, "shapeColor", defaults.shape_color),
        shape_size: deserialize_field(map, "shapeSize", defaults.shape_size),
        shape_opacity: deserialize_field(map, "shapeOpacity", defaults.shape_opacity),
        stamp_type: deserialize_field(map, "stampType", defaults.stamp_type),
        stamp_color: deserialize_field(map, "stampColor", defaults.stamp_color),
        stamp_size: deserialize_field(map, "stampSize", defaults.stamp_size),
        stamp_opacity: deserialize_field(map, "stampOpacity", defaults.stamp_opacity),
        text_color: deserialize_field(map, "textColor", defaults.text_color),
        text_size: deserialize_field(map, "textSize", defaults.text_size),
        text_opacity: deserialize_field(map, "textOpacity", defaults.text_opacity),
    }
}

fn parse_settings_json_tolerant(json: &str) -> Result<AppSettings, String> {
    let val: serde_json::Value =
        serde_json::from_str(json).map_err(|e| format!("Failed to parse settings JSON: {e}"))?;
    let defaults = AppSettings::default();
    let Some(map) = val.as_object() else {
        return Ok(defaults);
    };
    let annotation_tool_state = match map.get("annotationToolState") {
        Some(ts_val) => parse_annotation_tool_state_tolerant(ts_val),
        None => defaults.annotation_tool_state,
    };
    let library_navigation = match map.get("libraryNavigation") {
        Some(v) => parse_library_navigation_tolerant(v),
        None => defaults.library_navigation,
    };
    let reader_preferences = match map.get("readerPreferences") {
        Some(v) => parse_reader_preferences_tolerant(v),
        None => defaults.reader_preferences,
    };
    let annotation_preferences = match map.get("annotationPreferences") {
        Some(v) => parse_annotation_preferences_tolerant(v),
        None => defaults.annotation_preferences,
    };
    let metronome_preferences = match map.get("metronomePreferences") {
        Some(v) => parse_metronome_preferences_tolerant(v),
        None => defaults.metronome_preferences,
    };
    let piano_preferences = match map.get("pianoPreferences") {
        Some(v) => parse_piano_preferences_tolerant(v),
        None => defaults.piano_preferences,
    };
    Ok(AppSettings {
        language: deserialize_field(map, "language", defaults.language),
        note_naming: deserialize_field(map, "noteNaming", defaults.note_naming),
        theme: deserialize_field(map, "theme", defaults.theme),
        paper_tint: deserialize_field(map, "paperTint", defaults.paper_tint),
        reference_pitch_hz: deserialize_field(
            map,
            "referencePitchHz",
            defaults.reference_pitch_hz,
        ),
        swipe_enabled: deserialize_field(map, "swipeEnabled", defaults.swipe_enabled),
        tap_zones_enabled: deserialize_field(map, "tapZonesEnabled", defaults.tap_zones_enabled),
        half_page_mode_default: deserialize_field(
            map,
            "halfPageModeDefault",
            defaults.half_page_mode_default,
        ),
        auto_crop_default: deserialize_field(map, "autoCropDefault", defaults.auto_crop_default),
        default_voice_profile: deserialize_field(
            map,
            "defaultVoiceProfile",
            defaults.default_voice_profile,
        ),
        wake_lock_enabled: deserialize_field(map, "wakeLockEnabled", defaults.wake_lock_enabled),
        reading_mode: deserialize_field(map, "readingMode", defaults.reading_mode),
        two_finger_gestures_enabled: deserialize_field(
            map,
            "twoFingerGesturesEnabled",
            defaults.two_finger_gestures_enabled,
        ),
        annotation_toolbar_dock: deserialize_field(
            map,
            "annotationToolbarDock",
            defaults.annotation_toolbar_dock,
        ),
        annotation_tool_state,
        library_navigation,
        reader_preferences,
        annotation_preferences,
        metronome_preferences,
        piano_preferences,
    })
}

fn row_to_score(row: &rusqlite::Row<'_>) -> rusqlite::Result<ScoreRecord> {
    let tags_json: String = row.get(9)?;
    let crop_json: Option<String> = row.get(10)?;
    let saved_time_sig: Option<String> = row.get(12)?;
    let saved_pitch_json: Option<String> = row.get(13)?;

    let tags: Vec<String> = serde_json::from_str(&tags_json).unwrap_or_default();
    let crop: Option<CropSettings> = crop_json.and_then(|j| serde_json::from_str(&j).ok());
    let saved_time_signature = saved_time_sig.as_deref().and_then(TimeSignature::from_str_opt);
    let saved_pitch: Option<SavedPitch> =
        saved_pitch_json.and_then(|j| serde_json::from_str(&j).ok());

    Ok(ScoreRecord {
        id: row.get(0)?,
        file_path: row.get(1)?,
        sha256: row.get(2)?,
        title: row.get(3)?,
        filename: row.get(4)?,
        page_count: row.get(5)?,
        last_page: row.get::<_, u32>(6)?.max(1),
        last_opened_at: row.get(7)?,
        favorite: row.get::<_, i64>(8)? != 0,
        tags,
        crop,
        saved_bpm: row.get(11)?,
        saved_time_signature,
        saved_pitch,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_score(id: &str, path: &str, sha: &str, title: &str) -> ScoreRecord {
        ScoreRecord {
            id: id.to_string(),
            file_path: normalize_path_str(path),
            sha256: sha.to_string(),
            title: title.to_string(),
            filename: Path::new(path)
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("score.pdf")
                .to_string(),
            page_count: 4,
            last_page: 1,
            last_opened_at: None,
            favorite: false,
            tags: vec![],
            crop: None,
            saved_bpm: None,
            saved_time_signature: None,
            saved_pitch: None,
        }
    }

    #[test]
    fn folders_crud_and_idempotency() {
        let db = Db::open_in_memory().unwrap();
        let f1 = db.add_folder("C:/Scores/Kör/").unwrap();
        let f2 = db.add_folder("C:/Scores/Kör").unwrap();
        assert_eq!(f1.id, f2.id);

        let all = db.list_folders().unwrap();
        assert_eq!(all.len(), 1);

        db.remove_folder(&f1.id).unwrap();
        assert!(db.list_folders().unwrap().is_empty());
    }

    #[test]
    fn score_metadata_patch_preserves_omitted_and_clears_explicit_null() {
        let db = Db::open_in_memory().unwrap();
        let s = sample_score("s1", "C:/Music/Notl-sare_Bas.pdf", "abc123", "Änglamark");
        db.insert_score(&s).unwrap();

        let patched = db
            .update_score_metadata(
                "s1",
                ScoreMetadataPatch {
                    favorite: Some(true),
                    tags: Some(vec!["Bas".into(), "Kör".into(), "bas".into()]),
                    saved_bpm: Some(Some(88)),
                    saved_time_signature: Some(Some(TimeSignature::ThreeFour)),
                    saved_pitch: Some(Some(SavedPitch {
                        midi_notes: vec![43, 47, 50],
                        label: Some("G2 H2 D3".into()),
                        octave_offset: Some(0),
                    })),
                    ..Default::default()
                },
            )
            .unwrap();

        assert!(patched.favorite);
        assert_eq!(patched.tags, vec!["Bas", "Kör"]);
        assert_eq!(patched.saved_bpm, Some(88));
        assert_eq!(patched.saved_time_signature, Some(TimeSignature::ThreeFour));
        assert_eq!(
            patched.saved_pitch.as_ref().unwrap().midi_notes,
            vec![43, 47, 50]
        );

        // Omitting saved_bpm / saved_pitch keeps them intact; explicit null clears saved_bpm.
        let json_patch = r#"{"lastPage":3,"savedBpm":null}"#;
        let patch2: ScoreMetadataPatch = serde_json::from_str(json_patch).unwrap();
        let patched2 = db.update_score_metadata("s1", patch2).unwrap();
        assert_eq!(patched2.last_page, 3);
        assert_eq!(patched2.saved_bpm, None);
        assert_eq!(patched2.saved_time_signature, Some(TimeSignature::ThreeFour));
        assert!(patched2.saved_pitch.is_some());
    }

    #[test]
    fn score_filters_support_swedish_unicode_and_setlists() {
        let db = Db::open_in_memory().unwrap();
        let mut s1 = sample_score("s1", "C:/Music/anglamark.pdf", "h1", "Änglamark");
        s1.tags = vec!["Kör".into(), "Bas".into()];
        s1.favorite = true;
        s1.last_opened_at = Some("2026-11-22T10:00:00.000Z".into());

        let mut s2 = sample_score("s2", "C:/Music/varsang.pdf", "h2", "Vårsång");
        s2.tags = vec!["Tenor".into()];
        s2.last_opened_at = Some("2026-11-22T11:00:00.000Z".into());

        db.insert_score(&s1).unwrap();
        db.insert_score(&s2).unwrap();

        // Default order: most recently opened first
        let all = db.list_scores(None).unwrap();
        assert_eq!(all.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(), vec!["s2", "s1"]);

        // Swedish lowercase query matching uppercase Ä
        let q = db
            .list_scores(Some(&ScoreFilter {
                query: Some("ängla".into()),
                ..Default::default()
            }))
            .unwrap();
        assert_eq!(q.len(), 1);
        assert_eq!(q[0].id, "s1");

        // Tag filter + favorite
        let fav = db
            .list_scores(Some(&ScoreFilter {
                favorite_only: Some(true),
                tag: Some("kör".into()),
                ..Default::default()
            }))
            .unwrap();
        assert_eq!(fav.len(), 1);

        // Setlist order preserved
        let sl = db.create_setlist("Julkonsert").unwrap();
        db.set_setlist_items(
            &sl.id,
            vec![
                SetlistItem {
                    score_id: "s1".into(),
                    position: 0,
                },
                SetlistItem {
                    score_id: "s2".into(),
                    position: 1,
                },
            ],
        )
        .unwrap();
        let by_setlist = db
            .list_scores(Some(&ScoreFilter {
                setlist_id: Some(sl.id),
                ..Default::default()
            }))
            .unwrap();
        assert_eq!(
            by_setlist.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(),
            vec!["s1", "s2"]
        );
    }

    #[test]
    fn annotations_default_save_and_json_contract() {
        let db = Db::open_in_memory().unwrap();
        db.insert_score(&sample_score("s1", "C:/a.pdf", "sha1", "A"))
            .unwrap();

        let empty = db.get_page_annotations("s1", 2).unwrap();
        assert_eq!(empty.score_id, "s1");
        assert_eq!(empty.page_num, 2);
        assert_eq!(empty.layers.len(), 1);
        assert_eq!(empty.layers[0].id, "default");
        assert_eq!(empty.layers[0].name, "Anteckningar");
        assert!(empty.layers[0].visible);
        assert!(empty.items.is_empty());

        let page = PageAnnotations {
            score_id: "s1".into(),
            page_num: 2,
            layers: empty.layers,
            items: vec![
                AnnotationItem::Stroke(StrokeAnnotation {
                    id: "st1".into(),
                    layer_id: "default".into(),
                    tool: StrokeTool::Highlighter,
                    points: vec![
                        StrokePoint {
                            x: 0.1,
                            y: 0.2,
                            p: Some(0.5),
                        },
                        StrokePoint {
                            x: 0.3,
                            y: 0.2,
                            p: None,
                        },
                    ],
                    color: "#f7c948".into(),
                    width: 0.02,
                    opacity: Some(0.45),
                    multiply: Some(true),
                }),
                AnnotationItem::Shape(ShapeAnnotation {
                    id: "sh1".into(),
                    layer_id: "default".into(),
                    shape_type: ShapeType::Slur,
                    start: NormalizedPoint { x: 0.2, y: 0.4 },
                    end: NormalizedPoint { x: 0.5, y: 0.4 },
                    control: Some(NormalizedPoint { x: 0.35, y: 0.32 }),
                    color: "#141416".into(),
                    width: 0.004,
                    opacity: Some(0.85),
                }),
                AnnotationItem::Stamp(StampAnnotation {
                    id: "sm1".into(),
                    layer_id: "default".into(),
                    stamp_type: StampType::WatchConductor,
                    position: NormalizedPoint { x: 0.5, y: 0.15 },
                    scale: 1.2,
                    rotation: Some(0.0),
                    color: "#d64545".into(),
                    opacity: None,
                }),
                AnnotationItem::Text(TextAnnotation {
                    id: "tx1".into(),
                    layer_id: "default".into(),
                    position: NormalizedPoint { x: 0.6, y: 0.7 },
                    text: "Andas ej!".into(),
                    font_size: 0.025,
                    color: "#d64545".into(),
                    bg_color: Some("#ffffff".into()),
                    opacity: Some(0.9),
                }),
            ],
            updated_at: String::new(),
        };

        let saved = db.save_page_annotations(page).unwrap();
        assert!(!saved.updated_at.is_empty());

        // Verify exact camelCase JSON serialization matching src/types/index.ts
        let serialized = serde_json::to_value(&saved).unwrap();
        assert_eq!(serialized["scoreId"], "s1");
        assert_eq!(serialized["pageNum"], 2);
        assert_eq!(serialized["items"][0]["kind"], "stroke");
        assert_eq!(serialized["items"][0]["layerId"], "default");
        assert_eq!(serialized["items"][1]["kind"], "shape");
        assert_eq!(serialized["items"][1]["shapeType"], "slur");
        assert_eq!(serialized["items"][2]["kind"], "stamp");
        assert_eq!(serialized["items"][2]["stampType"], "watch_conductor");
        assert_eq!(serialized["items"][3]["kind"], "text");
        assert_eq!(serialized["items"][3]["fontSize"], 0.025);
        assert_eq!(serialized["items"][3]["bgColor"], "#ffffff");

        let score_anns = db.get_score_annotations("s1").unwrap();
        assert_eq!(score_anns.len(), 1);

        db.clear_page_annotations("s1", 2).unwrap();
        assert!(db.get_page_annotations("s1", 2).unwrap().items.is_empty());
    }

    #[test]
    fn bookmarks_setlists_and_cascade_delete() {
        let db = Db::open_in_memory().unwrap();
        db.insert_score(&sample_score("s1", "C:/a.pdf", "sha1", "A"))
            .unwrap();

        let bm = db
            .upsert_bookmark(UpsertBookmarkInput {
                id: None,
                score_id: "s1".into(),
                page_num: 3,
                label: "Takt 42".into(),
            })
            .unwrap();
        let bm_updated = db
            .upsert_bookmark(UpsertBookmarkInput {
                id: Some(bm.id.clone()),
                score_id: "s1".into(),
                page_num: 4,
                label: "Refräng".into(),
            })
            .unwrap();
        assert_eq!(bm_updated.id, bm.id);
        assert_eq!(bm_updated.page_num, 4);
        assert_eq!(db.list_bookmarks("s1").unwrap().len(), 1);

        let sl = db.create_setlist("Konsert").unwrap();
        let sl = db.rename_setlist(&sl.id, "Vårkonsert").unwrap();
        assert_eq!(sl.name, "Vårkonsert");
        let sl = db
            .set_setlist_items(
                &sl.id,
                vec![SetlistItem {
                    score_id: "s1".into(),
                    position: 0,
                }],
            )
            .unwrap();
        assert_eq!(sl.items.len(), 1);

        // Deleting score cascades to bookmarks, annotations, and setlist_items
        db.delete_score_record("s1").unwrap();
        assert!(db.list_bookmarks("s1").unwrap().is_empty());
        assert!(db.list_setlists().unwrap()[0].items.is_empty());
    }

    #[test]
    fn settings_defaults_and_pitch_clamping() {
        let db = Db::open_in_memory().unwrap();
        let defaults = db.get_settings().unwrap();
        assert_eq!(defaults.language, AppLanguage::Sv);
        assert_eq!(defaults.note_naming, NoteNaming::Auto);
        assert_eq!(defaults.reference_pitch_hz, 440.0);
        assert!(defaults.auto_crop_default);
        assert!(defaults.wake_lock_enabled);

        let mut custom = defaults;
        custom.language = AppLanguage::En;
        custom.note_naming = NoteNaming::Sv;
        custom.reference_pitch_hz = 450.0; // clamps to 444.0
        let saved = db.save_settings(custom).unwrap();
        assert_eq!(saved.reference_pitch_hz, 444.0);
        assert_eq!(db.get_settings().unwrap().language, AppLanguage::En);
    }

    #[test]
    fn bookmark_upsert_enforces_cross_score_isolation() {
        let db = Db::open_in_memory().unwrap();
        db.insert_score(&sample_score("s1", "C:/a.pdf", "sha1", "A"))
            .unwrap();
        db.insert_score(&sample_score("s2", "C:/b.pdf", "sha2", "B"))
            .unwrap();

        let bm = db
            .upsert_bookmark(UpsertBookmarkInput {
                id: None,
                score_id: "s1".into(),
                page_num: 2,
                label: "Vers 1".into(),
            })
            .unwrap();

        let err = db
            .upsert_bookmark(UpsertBookmarkInput {
                id: Some(bm.id.clone()),
                score_id: "s2".into(),
                page_num: 9,
                label: "Hijack".into(),
            })
            .unwrap_err();
        assert!(err.contains("different") || err.contains("belong"));

        let s1_bookmarks = db.list_bookmarks("s1").unwrap();
        assert_eq!(s1_bookmarks.len(), 1);
        assert_eq!(s1_bookmarks[0].label, "Vers 1");
        assert_eq!(s1_bookmarks[0].page_num, 2);
        assert!(db.list_bookmarks("s2").unwrap().is_empty());
    }

    #[test]
    fn save_page_annotations_rejects_invalid_color_and_nan_coordinates() {
        let db = Db::open_in_memory().unwrap();
        db.insert_score(&sample_score("s1", "C:/a.pdf", "sha1", "A"))
            .unwrap();

        let base_layers = db.get_page_annotations("s1", 1).unwrap().layers;

        let bad_color = PageAnnotations {
            score_id: "s1".into(),
            page_num: 1,
            layers: base_layers.clone(),
            items: vec![AnnotationItem::Stamp(StampAnnotation {
                id: "sm1".into(),
                layer_id: "default".into(),
                stamp_type: StampType::Breath,
                position: NormalizedPoint { x: 0.5, y: 0.5 },
                scale: 1.0,
                rotation: None,
                color: "url(javascript:alert(1))".into(),
                opacity: None,
            })],
            updated_at: String::new(),
        };
        assert!(db.save_page_annotations(bad_color).is_err());

        let bad_nan = PageAnnotations {
            score_id: "s1".into(),
            page_num: 1,
            layers: base_layers.clone(),
            items: vec![AnnotationItem::Stroke(StrokeAnnotation {
                id: "st1".into(),
                layer_id: "default".into(),
                tool: StrokeTool::Pen,
                points: vec![StrokePoint {
                    x: f64::NAN,
                    y: 0.2,
                    p: None,
                }],
                color: "rgba(20, 20, 22, 0.8)".into(),
                width: 0.01,
                opacity: Some(1.0),
                multiply: None,
            })],
            updated_at: String::new(),
        };
        assert!(db.save_page_annotations(bad_nan).is_err());

        // Valid rgb/rgba colors succeed
        let valid = PageAnnotations {
            score_id: "s1".into(),
            page_num: 1,
            layers: base_layers,
            items: vec![AnnotationItem::Text(TextAnnotation {
                id: "tx1".into(),
                layer_id: "default".into(),
                position: NormalizedPoint { x: 0.2, y: 0.3 },
                text: "Forte".into(),
                font_size: 0.03,
                color: "rgb(20, 20, 22)".into(),
                bg_color: Some("rgba(255, 255, 255, 0.9)".into()),
                opacity: None,
            })],
            updated_at: String::new(),
        };
        assert!(db.save_page_annotations(valid).is_ok());
    }

    #[test]
    fn settings_persist_reading_mode_gestures_dock_and_tool_state_with_legacy_compatibility() {
        let db = Db::open_in_memory().unwrap();

        // Defaults check
        let defaults = db.get_settings().unwrap();
        assert_eq!(defaults.reading_mode, ReadingMode::Page);
        assert!(defaults.two_finger_gestures_enabled);
        assert_eq!(defaults.annotation_toolbar_dock, AnnotationToolbarDock::Top);
        assert_eq!(defaults.annotation_tool_state.tool, AnnotationTool::Highlighter);
        assert_eq!(defaults.annotation_tool_state.highlighter_color, "#f7c948");
        assert!((defaults.annotation_tool_state.highlighter_opacity - 0.48).abs() < 1e-9);
        assert_eq!(defaults.annotation_tool_state.pen_opacity, 1.0);
        assert_eq!(defaults.annotation_tool_state.shape_type, ShapeType::Slur);
        assert_eq!(defaults.annotation_tool_state.stamp_type, StampType::Breath);

        // Legacy settings JSON missing new fields deserializes cleanly with defaults
        db.conn
            .execute(
                "INSERT INTO settings (key, value_json) VALUES ('app_settings', ?1)",
                params![r#"{"language":"en","referencePitchHz":442,"wakeLockEnabled":false}"#],
            )
            .unwrap();
        let legacy_loaded = db.get_settings().unwrap();
        assert_eq!(legacy_loaded.language, AppLanguage::En);
        assert_eq!(legacy_loaded.reference_pitch_hz, 442.0);
        assert!(!legacy_loaded.wake_lock_enabled);
        assert_eq!(legacy_loaded.reading_mode, ReadingMode::Page);
        assert!(legacy_loaded.two_finger_gestures_enabled);
        assert_eq!(legacy_loaded.annotation_toolbar_dock, AnnotationToolbarDock::Top);
        assert!((legacy_loaded.annotation_tool_state.highlighter_opacity - 0.48).abs() < 1e-9);

        // Partial annotationToolState JSON preserves nested defaults
        db.conn
            .execute(
                "INSERT INTO settings (key, value_json) VALUES ('app_settings', ?1)
                 ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json",
                params![r#"{"readingMode":"horizontal","annotationToolState":{"tool":"pen","penOpacity":0.02}}"#],
            )
            .unwrap();
        let partial_loaded = db.get_settings().unwrap();
        assert_eq!(partial_loaded.reading_mode, ReadingMode::Horizontal);
        assert_eq!(partial_loaded.annotation_tool_state.tool, AnnotationTool::Pen);
        assert_eq!(partial_loaded.annotation_tool_state.pen_opacity, 0.1);
        assert!((partial_loaded.annotation_tool_state.highlighter_opacity - 0.48).abs() < 1e-9);
        assert_eq!(partial_loaded.annotation_tool_state.shape_type, ShapeType::Slur);

        // Save full custom settings + clamp out-of-range/NaN opacities and invalid colors
        let custom = AppSettings {
            reading_mode: ReadingMode::Vertical,
            two_finger_gestures_enabled: false,
            annotation_toolbar_dock: AnnotationToolbarDock::Bottom,
            annotation_tool_state: AnnotationToolState {
                tool: AnnotationTool::Stamp,
                highlighter_opacity: 0.05, // clamps to 0.1
                pen_opacity: 1.8,          // clamps to 1.0
                shape_opacity: f64::NAN,   // falls back to 1.0
                stamp_type: StampType::Fermata,
                stamp_opacity: 0.72,
                text_color: "javascript:bad".into(), // falls back to #141416
                text_opacity: 0.65,
                ..Default::default()
            },
            ..Default::default()
        };

        let saved = db.save_settings(custom).unwrap();
        assert_eq!(saved.reading_mode, ReadingMode::Vertical);
        assert!(!saved.two_finger_gestures_enabled);
        assert_eq!(saved.annotation_toolbar_dock, AnnotationToolbarDock::Bottom);
        assert_eq!(saved.annotation_tool_state.tool, AnnotationTool::Stamp);
        assert_eq!(saved.annotation_tool_state.highlighter_opacity, 0.1);
        assert_eq!(saved.annotation_tool_state.pen_opacity, 1.0);
        assert_eq!(saved.annotation_tool_state.shape_opacity, 1.0);
        assert_eq!(saved.annotation_tool_state.stamp_type, StampType::Fermata);
        assert_eq!(saved.annotation_tool_state.stamp_opacity, 0.72);
        assert_eq!(saved.annotation_tool_state.text_color, "#141416");
        assert_eq!(saved.annotation_tool_state.text_opacity, 0.65);

        let reloaded = db.get_settings().unwrap();
        assert_eq!(reloaded, saved);
    }

    #[test]
    fn annotations_support_optional_opacity_and_legacy_json_without_opacity() {
        let db = Db::open_in_memory().unwrap();
        db.insert_score(&sample_score("s1", "C:/a.pdf", "sha1", "A"))
            .unwrap();

        // Legacy annotation JSON lacking `opacity` on stroke/shape/stamp/text (or explicit null)
        let legacy_json = serde_json::json!({
            "layers": [{ "id": "default", "name": "Anteckningar", "visible": true }],
            "items": [
                {
                    "kind": "stroke",
                    "id": "st-legacy",
                    "layerId": "default",
                    "tool": "highlighter",
                    "points": [{ "x": 0.1, "y": 0.2 }, { "x": 0.3, "y": 0.2 }],
                    "color": "#f7c948",
                    "width": 0.02
                },
                {
                    "kind": "shape",
                    "id": "sh-legacy",
                    "layerId": "default",
                    "shapeType": "line",
                    "start": { "x": 0.2, "y": 0.3 },
                    "end": { "x": 0.6, "y": 0.3 },
                    "color": "#d64545",
                    "width": 0.004,
                    "opacity": null
                },
                {
                    "kind": "stamp",
                    "id": "sm-legacy",
                    "layerId": "default",
                    "stampType": "breath",
                    "position": { "x": 0.4, "y": 0.5 },
                    "scale": 1.0,
                    "color": "#d64545"
                },
                {
                    "kind": "text",
                    "id": "tx-legacy",
                    "layerId": "default",
                    "position": { "x": 0.5, "y": 0.6 },
                    "text": "p",
                    "fontSize": 0.02,
                    "color": "#141416"
                }
            ]
        });

        db.conn
            .execute(
                "INSERT INTO annotations (score_id, page_num, data_json, updated_at)
                 VALUES (?1, ?2, ?3, ?4)",
                params!["s1", 1, legacy_json.to_string(), "2026-11-27T10:00:00Z"],
            )
            .unwrap();

        let loaded = db.get_page_annotations("s1", 1).unwrap();
        assert_eq!(loaded.items.len(), 4);
        assert!(matches!(&loaded.items[0], AnnotationItem::Stroke(s) if s.opacity.is_none()));
        assert!(matches!(&loaded.items[1], AnnotationItem::Shape(s) if s.opacity.is_none()));
        assert!(matches!(&loaded.items[2], AnnotationItem::Stamp(s) if s.opacity.is_none()));
        assert!(matches!(&loaded.items[3], AnnotationItem::Text(s) if s.opacity.is_none()));

        let score_pages = db.get_score_annotations("s1").unwrap();
        assert_eq!(score_pages.len(), 1);

        // Re-saving legacy annotations without opacity succeeds
        db.save_page_annotations(loaded).unwrap();

        // Reject invalid opacity values across all annotation types
        let base_layers = db.get_page_annotations("s1", 1).unwrap().layers;
        let invalid_items = vec![
            AnnotationItem::Stroke(StrokeAnnotation {
                id: "bad-st".into(),
                layer_id: "default".into(),
                tool: StrokeTool::Pen,
                points: vec![StrokePoint { x: 0.1, y: 0.1, p: None }],
                color: "#d64545".into(),
                width: 0.01,
                opacity: Some(-0.1),
                multiply: None,
            }),
            AnnotationItem::Shape(ShapeAnnotation {
                id: "bad-sh".into(),
                layer_id: "default".into(),
                shape_type: ShapeType::Line,
                start: NormalizedPoint { x: 0.1, y: 0.1 },
                end: NormalizedPoint { x: 0.2, y: 0.2 },
                control: None,
                color: "#d64545".into(),
                width: 0.01,
                opacity: Some(1.2),
            }),
            AnnotationItem::Stamp(StampAnnotation {
                id: "bad-sm".into(),
                layer_id: "default".into(),
                stamp_type: StampType::Breath,
                position: NormalizedPoint { x: 0.5, y: 0.5 },
                scale: 1.0,
                rotation: None,
                color: "#d64545".into(),
                opacity: Some(f64::NAN),
            }),
            AnnotationItem::Text(TextAnnotation {
                id: "bad-tx".into(),
                layer_id: "default".into(),
                position: NormalizedPoint { x: 0.5, y: 0.5 },
                text: "f".into(),
                font_size: 0.02,
                color: "#141416".into(),
                bg_color: None,
                opacity: Some(f64::INFINITY),
            }),
        ];

        for item in invalid_items {
            let err = db
                .save_page_annotations(PageAnnotations {
                    score_id: "s1".into(),
                    page_num: 1,
                    layers: base_layers.clone(),
                    items: vec![item],
                    updated_at: String::new(),
                })
                .unwrap_err();
            assert!(err.contains("opacity"), "unexpected error: {err}");
        }

        // Reject zero widths on stroke and shape (matching TS & text fontSize > 0)
        let zero_stroke = db
            .save_page_annotations(PageAnnotations {
                score_id: "s1".into(),
                page_num: 1,
                layers: base_layers.clone(),
                items: vec![AnnotationItem::Stroke(StrokeAnnotation {
                    id: "zero-st".into(),
                    layer_id: "default".into(),
                    tool: StrokeTool::Pen,
                    points: vec![StrokePoint { x: 0.1, y: 0.1, p: None }],
                    color: "#d64545".into(),
                    width: 0.0,
                    opacity: None,
                    multiply: None,
                })],
                updated_at: String::new(),
            })
            .unwrap_err();
        assert!(zero_stroke.contains("width"));

        let zero_shape = db
            .save_page_annotations(PageAnnotations {
                score_id: "s1".into(),
                page_num: 1,
                layers: base_layers.clone(),
                items: vec![AnnotationItem::Shape(ShapeAnnotation {
                    id: "zero-sh".into(),
                    layer_id: "default".into(),
                    shape_type: ShapeType::Line,
                    start: NormalizedPoint { x: 0.1, y: 0.1 },
                    end: NormalizedPoint { x: 0.2, y: 0.2 },
                    control: None,
                    color: "#d64545".into(),
                    width: 0.0,
                    opacity: None,
                })],
                updated_at: String::new(),
            })
            .unwrap_err();
        assert!(zero_shape.contains("width"));

        // Canonicalize -0.0 opacity to +0.0 before persisting
        let neg_zero_saved = db
            .save_page_annotations(PageAnnotations {
                score_id: "s1".into(),
                page_num: 1,
                layers: base_layers,
                items: vec![AnnotationItem::Stroke(StrokeAnnotation {
                    id: "neg-zero-st".into(),
                    layer_id: "default".into(),
                    tool: StrokeTool::Pen,
                    points: vec![StrokePoint { x: 0.1, y: 0.1, p: None }],
                    color: "#d64545".into(),
                    width: 0.01,
                    opacity: Some(-0.0),
                    multiply: None,
                })],
                updated_at: String::new(),
            })
            .unwrap();
        let saved_json = serde_json::to_string(&neg_zero_saved).unwrap();
        assert!(!saved_json.contains("-0.0"), "unexpected -0.0 in {saved_json}");
        assert!(matches!(
            &neg_zero_saved.items[0],
            AnnotationItem::Stroke(s) if s.opacity == Some(0.0) && !s.opacity.unwrap().is_sign_negative()
        ));
    }

    #[test]
    fn settings_recover_from_explicit_null_and_unknown_enum_variants() {
        let db = Db::open_in_memory().unwrap();

        // Explicit null on top-level enum and nested struct
        db.conn
            .execute(
                "INSERT INTO settings (key, value_json) VALUES ('app_settings', ?1)
                 ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json",
                params![r#"{"readingMode":null,"annotationToolState":null}"#],
            )
            .unwrap();
        let recovered_nulls = db.get_settings().unwrap();
        assert_eq!(recovered_nulls.reading_mode, ReadingMode::Page);
        assert_eq!(
            recovered_nulls.annotation_tool_state,
            AnnotationToolState::default()
        );

        // Unknown enum variants & null subfields preserve valid sibling fields
        db.conn
            .execute(
                "INSERT INTO settings (key, value_json) VALUES ('app_settings', ?1)
                 ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json",
                params![
                    r#"{"readingMode":"split","theme":"neon","annotationToolState":{"highlighterOpacity":null,"stampType":"finger1","tool":"pen","penOpacity":0.02}}"#
                ],
            )
            .unwrap();
        let recovered_mixed = db.get_settings().unwrap();
        assert_eq!(recovered_mixed.reading_mode, ReadingMode::Page);
        assert_eq!(recovered_mixed.theme, AppTheme::Dark);
        assert_eq!(recovered_mixed.annotation_tool_state.tool, AnnotationTool::Pen);
        assert_eq!(recovered_mixed.annotation_tool_state.pen_opacity, 0.1);
        assert!(
            (recovered_mixed.annotation_tool_state.highlighter_opacity - 0.48).abs() < 1e-9
        );
        assert_eq!(
            recovered_mixed.annotation_tool_state.stamp_type,
            StampType::Breath
        );

        // Wrong field types inside annotationToolState also fall back cleanly
        db.conn
            .execute(
                "INSERT INTO settings (key, value_json) VALUES ('app_settings', ?1)
                 ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json",
                params![
                    r#"{"language":123,"annotationToolState":{"penColor":null,"shapeType":"triangle","textOpacity":"high","shapeOpacity":0.7}}"#
                ],
            )
            .unwrap();
        let recovered_types = db.get_settings().unwrap();
        assert_eq!(recovered_types.language, AppLanguage::Sv);
        assert_eq!(recovered_types.annotation_tool_state.pen_color, "#d64545");
        assert_eq!(
            recovered_types.annotation_tool_state.shape_type,
            ShapeType::Slur
        );
        assert_eq!(recovered_types.annotation_tool_state.text_opacity, 1.0);
        assert_eq!(recovered_types.annotation_tool_state.shape_opacity, 0.7);

        // Corrupt JSON still returns Err
        db.conn
            .execute(
                "INSERT INTO settings (key, value_json) VALUES ('app_settings', ?1)
                 ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json",
                params!["{not valid json"],
            )
            .unwrap();
        assert!(db.get_settings().is_err());
    }

    #[test]
    fn migrates_legacy_setlists_table_and_preserves_manual_setlists() {
        let db_path = std::env::temp_dir().join(format!("notl_sare_mig_{}.db", new_id("mig")));
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch(
                "
                CREATE TABLE folders (
                    id TEXT PRIMARY KEY,
                    path TEXT UNIQUE NOT NULL,
                    added_at TEXT NOT NULL
                );
                CREATE TABLE scores (
                    id TEXT PRIMARY KEY,
                    file_path TEXT UNIQUE NOT NULL,
                    sha256 TEXT NOT NULL,
                    title TEXT NOT NULL,
                    filename TEXT NOT NULL,
                    page_count INTEGER NOT NULL DEFAULT 0,
                    last_page INTEGER NOT NULL DEFAULT 1,
                    last_opened_at TEXT,
                    favorite INTEGER NOT NULL DEFAULT 0,
                    tags_json TEXT NOT NULL DEFAULT '[]',
                    crop_json TEXT,
                    saved_bpm INTEGER,
                    saved_time_signature TEXT,
                    saved_pitch_json TEXT
                );
                CREATE TABLE annotations (
                    score_id TEXT NOT NULL,
                    page_num INTEGER NOT NULL,
                    data_json TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    PRIMARY KEY (score_id, page_num)
                );
                CREATE TABLE bookmarks (
                    id TEXT PRIMARY KEY,
                    score_id TEXT NOT NULL,
                    page_num INTEGER NOT NULL,
                    label TEXT NOT NULL,
                    created_at TEXT NOT NULL
                );
                CREATE TABLE setlists (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    created_at TEXT NOT NULL
                );
                CREATE TABLE setlist_items (
                    setlist_id TEXT NOT NULL,
                    score_id TEXT NOT NULL,
                    position INTEGER NOT NULL,
                    PRIMARY KEY (setlist_id, position)
                );
                CREATE TABLE settings (
                    key TEXT PRIMARY KEY,
                    value_json TEXT NOT NULL
                );
                INSERT INTO scores (id, file_path, sha256, title, filename)
                VALUES ('sc1', 'C:/Scores/legacy.pdf', 'sha-legacy', 'Legacy', 'legacy.pdf');
                INSERT INTO scores (id, file_path, sha256, title, filename)
                VALUES ('sc2', 'C:/Scores/legacy2.pdf', 'sha-legacy2', 'Legacy 2', 'legacy2.pdf');
                INSERT INTO setlists (id, name, created_at)
                VALUES ('sl-manual', 'Manuell konsert', '2026-01-01T10:00:00.000Z');
                INSERT INTO setlist_items (setlist_id, score_id, position)
                VALUES ('sl-manual', 'sc1', 0), ('sl-manual', 'sc2', 1);
                ",
            )
            .unwrap();
        }

        let db = Db::open_at(&db_path).unwrap();
        let all = db.list_setlists().unwrap();
        assert_eq!(all.len(), 1);
        assert_eq!(all[0].id, "sl-manual");
        assert_eq!(all[0].name, "Manuell konsert");
        assert_eq!(all[0].source_folder_path, None);
        assert_eq!(all[0].folder_sync_mode, None);
        assert_eq!(all[0].last_synced_at, None);
        assert_eq!(all[0].items.len(), 2);

        // Existing manual setlists remain fully editable
        let renamed = db.rename_setlist("sl-manual", "Redigerad konsert").unwrap();
        assert_eq!(renamed.name, "Redigerad konsert");
        let reordered = db
            .set_setlist_items(
                "sl-manual",
                vec![
                    SetlistItem {
                        score_id: "sc2".into(),
                        position: 0,
                    },
                    SetlistItem {
                        score_id: "sc1".into(),
                        position: 1,
                    },
                ],
            )
            .unwrap();
        assert_eq!(reordered.items[0].score_id, "sc2");
        assert_eq!(reordered.source_folder_path, None);

        // Folder-linked setlists persist all folder columns
        let linked = db
            .create_setlist_with_folder(
                "2026-12 julkonsert",
                Some(r"C:\Noter\Sönerna\2026-12 julkonsert"),
                Some(FolderSyncMode::Single),
                Some("2026-12-01T12:00:00.000Z"),
            )
            .unwrap();
        assert_eq!(
            linked.source_folder_path.as_deref(),
            Some(r"C:\Noter\Sönerna\2026-12 julkonsert")
        );
        assert_eq!(linked.folder_sync_mode, Some(FolderSyncMode::Single));
        assert_eq!(
            linked.last_synced_at.as_deref(),
            Some("2026-12-01T12:00:00.000Z")
        );

        let fetched = db.get_setlist(&linked.id).unwrap().unwrap();
        assert_eq!(fetched, linked);

        // Unknown legacy/corrupt folder_sync_mode string degrades tolerantly to None
        db.conn
            .execute(
                "UPDATE setlists SET folder_sync_mode = 'legacy_unknown' WHERE id = ?1",
                params![linked.id],
            )
            .unwrap();
        let tolerant = db.get_setlist(&linked.id).unwrap().unwrap();
        assert_eq!(tolerant.folder_sync_mode, None);

        drop(db);
        let _ = std::fs::remove_file(&db_path);
    }

    #[test]
    fn settings_persist_r5_preferences_and_recover_tolerantly() {
        let db = Db::open_in_memory().unwrap();

        // 1. Defaults match TypeScript DEFAULT_APP_SETTINGS
        let defaults = db.get_settings().unwrap();
        assert_eq!(defaults.library_navigation.active_tab, LibraryTabMode::Scores);
        assert_eq!(defaults.library_navigation.selected_setlist_id, None);
        assert_eq!(defaults.library_navigation.search_query, "");
        assert_eq!(defaults.library_navigation.library_sort.field, LibrarySortField::Title);
        assert_eq!(defaults.library_navigation.library_sort.dir, SortDirection::Asc);
        assert_eq!(defaults.library_navigation.setlist_sort.field, SetlistSortField::Name);
        assert_eq!(defaults.library_navigation.setlist_item_sort.field, SetlistItemSortField::Position);
        assert_eq!(defaults.library_navigation.setlist_filters.source, SetlistSourceFilter::All);
        assert_eq!(defaults.library_navigation.setlist_filters.emptiness, SetlistEmptinessFilter::All);
        assert_eq!(defaults.reader_preferences.zoom_scale, 1.0);
        assert_eq!(defaults.reader_preferences.half_page_mode, None);
        assert!(defaults.annotation_preferences.show_all_annotations);
        assert_eq!(defaults.annotation_preferences.active_layer_id, "default");
        assert!(!defaults.annotation_preferences.toolbar_collapsed);
        assert_eq!(defaults.metronome_preferences.bpm, 100);
        assert_eq!(defaults.metronome_preferences.time_signature, TimeSignature::FourFour);
        assert!(!defaults.metronome_preferences.audible);
        assert!((defaults.metronome_preferences.volume - 0.7).abs() < 1e-9);
        assert!(!defaults.metronome_preferences.collapsed);
        assert_eq!(defaults.piano_preferences.start_midi, 36);
        assert!((defaults.piano_preferences.volume - 0.75).abs() < 1e-9);
        assert!(!defaults.piano_preferences.hold);
        assert!(!defaults.piano_preferences.collapsed);

        // 2. Full round-trip + clamping/sanitization
        let mut custom = defaults;
        custom.library_navigation.active_tab = LibraryTabMode::Setlists;
        custom.library_navigation.selected_setlist_id = Some("  sl-42  ".to_string());
        custom.library_navigation.search_query = "a".repeat(250);
        custom.library_navigation.library_sort = LibrarySortConfig {
            field: LibrarySortField::Pages,
            dir: SortDirection::Desc,
        };
        custom.library_navigation.library_filters.favorites = true;
        custom.library_navigation.library_filters.tags = vec!["Bas".into(), "Bas".into(), "".into()];
        custom.library_navigation.setlist_filters = SetlistFilters {
            source: SetlistSourceFilter::Folder,
            emptiness: SetlistEmptinessFilter::NonEmpty,
        };
        custom.library_navigation.setlist_item_sort = SetlistItemSortConfig {
            field: SetlistItemSortField::Bpm,
            dir: SortDirection::Desc,
        };
        custom.reader_preferences = ReaderPreferences {
            zoom_scale: 9.5, // clamps to 4.0
            half_page_mode: Some(true),
        };
        custom.annotation_preferences = AnnotationPreferences {
            show_all_annotations: false,
            active_layer_id: "   ".to_string(), // falls back to "default"
            toolbar_collapsed: true,
        };
        custom.metronome_preferences = MetronomePreferences {
            bpm: 999, // clamps to 240
            time_signature: TimeSignature::SixEight,
            audible: true,
            volume: -0.5, // clamps to 0.0
            collapsed: true,
        };
        custom.piano_preferences = PianoPreferences {
            start_midi: 12, // clamps to 24
            volume: 2.0,    // clamps to 1.0
            hold: true,
            collapsed: true,
        };

        let saved = db.save_settings(custom).unwrap();
        assert_eq!(saved.library_navigation.selected_setlist_id.as_deref(), Some("sl-42"));
        assert_eq!(saved.library_navigation.search_query.chars().count(), 200);
        assert_eq!(saved.library_navigation.library_filters.tags, vec!["Bas"]);
        assert_eq!(saved.reader_preferences.zoom_scale, 4.0);
        assert_eq!(saved.reader_preferences.half_page_mode, Some(true));
        assert!(!saved.annotation_preferences.show_all_annotations);
        assert_eq!(saved.annotation_preferences.active_layer_id, "default");
        assert!(saved.annotation_preferences.toolbar_collapsed);
        assert_eq!(saved.metronome_preferences.bpm, 240);
        assert_eq!(saved.metronome_preferences.time_signature, TimeSignature::SixEight);
        assert!(saved.metronome_preferences.audible);
        assert_eq!(saved.metronome_preferences.volume, 0.0);
        assert_eq!(saved.piano_preferences.start_midi, 24);
        assert_eq!(saved.piano_preferences.volume, 1.0);
        assert!(saved.piano_preferences.hold);

        let reloaded = db.get_settings().unwrap();
        assert_eq!(reloaded, saved);

        // Check exact camelCase JSON keys including snake_case non_empty
        let json_val = serde_json::to_value(&saved).unwrap();
        assert_eq!(json_val["libraryNavigation"]["activeTab"], "setlists");
        assert_eq!(json_val["libraryNavigation"]["setlistFilters"]["emptiness"], "non_empty");
        assert_eq!(json_val["libraryNavigation"]["setlistItemSort"]["field"], "bpm");
        assert_eq!(json_val["readerPreferences"]["zoomScale"], 4.0);
        assert_eq!(json_val["annotationPreferences"]["toolbarCollapsed"], true);
        assert_eq!(json_val["metronomePreferences"]["timeSignature"], "6/8");
        assert_eq!(json_val["pianoPreferences"]["startMidi"], 24);

        // 3. Tolerant recovery when legacy or malformed partial JSON is stored
        db.conn
            .execute(
                "INSERT INTO settings (key, value_json) VALUES ('app_settings', ?1)
                 ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json",
                params![
                    r#"{
                        "libraryNavigation": {
                            "activeTab": "invalid_tab",
                            "setlistItemSort": { "field": "bpm", "dir": "invalid" },
                            "setlistFilters": { "source": "folder", "emptiness": "bogus" }
                        },
                        "readerPreferences": { "zoomScale": 0.2, "halfPageMode": "yes" },
                        "metronomePreferences": { "bpm": 88.6, "timeSignature": "7/8", "audible": true },
                        "pianoPreferences": { "startMidi": 48, "hold": true }
                    }"#
                ],
            )
            .unwrap();
        let recovered = db.get_settings().unwrap();
        assert_eq!(recovered.library_navigation.active_tab, LibraryTabMode::Scores);
        assert_eq!(recovered.library_navigation.setlist_item_sort.field, SetlistItemSortField::Bpm);
        assert_eq!(recovered.library_navigation.setlist_item_sort.dir, SortDirection::Asc);
        assert_eq!(recovered.library_navigation.setlist_filters.source, SetlistSourceFilter::Folder);
        assert_eq!(recovered.library_navigation.setlist_filters.emptiness, SetlistEmptinessFilter::All);
        assert_eq!(recovered.reader_preferences.zoom_scale, 1.0);
        assert_eq!(recovered.reader_preferences.half_page_mode, None);
        assert_eq!(recovered.metronome_preferences.bpm, 89);
        assert_eq!(recovered.metronome_preferences.time_signature, TimeSignature::FourFour);
        assert!(recovered.metronome_preferences.audible);
        assert_eq!(recovered.piano_preferences.start_midi, 48);
        assert!(recovered.piano_preferences.hold);
    }
}
