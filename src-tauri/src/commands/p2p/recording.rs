// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

use crate::AppState;
use lazy_static::lazy_static;
use serde::{Deserialize, Serialize};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use tauri::{AppHandle, State, Emitter};

#[cfg(windows)]
use windows::{
    core::{HSTRING, PCWSTR},
    Win32::{
        Foundation::RECT,
        Graphics::Gdi::{
            CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject,
            GetDC, GetDIBits, ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER,
            DIB_RGB_COLORS,
        },
        Media::MediaFoundation::{
            IMFMediaType, IMFSinkWriter, MFCreateMediaType, MFCreateMemoryBuffer,
            MFCreateSample, MFCreateSinkWriterFromURL, MFShutdown, MFStartup,
            MFVideoFormat_H264, MFVideoFormat_NV12, MFVideoInterlace_Progressive,
            MF_MT_AVG_BITRATE, MF_MT_FRAME_RATE, MF_MT_FRAME_SIZE,
            MF_MT_INTERLACE_MODE, MF_MT_MAJOR_TYPE, MF_MT_SUBTYPE, MF_VERSION,
            MFSTARTUP_NOSOCKET, MFMediaType_Video,
        },
        Storage::Xps::{PrintWindow, PRINT_WINDOW_FLAGS},
        System::Com::{CoInitializeEx, CoUninitialize, COINIT_MULTITHREADED},
        UI::WindowsAndMessaging::{FindWindowW, GetClientRect},
    },
};

// ── Types ─────────────────────────────────────────────────────────────────────

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct RecordingInfo {
    pub recording_id: String,
    pub file_path: String,
    pub session_id: Option<String>,
    pub duration_s: i64,
    pub size_bytes: i64,
    pub created_at: String,
    pub edited: bool,
    pub transcript: Option<String>,
    pub ai_analysis: Option<String>,
}

struct RecordState {
    active: bool,
    start_time: Option<std::time::Instant>,
    file_path: Option<String>,
    stop_flag: Option<Arc<AtomicBool>>,
    recorder_thread: Option<std::thread::JoinHandle<()>>,
}

impl RecordState {
    fn new() -> Self {
        Self {
            active: false,
            start_time: None,
            file_path: None,
            stop_flag: None,
            recorder_thread: None,
        }
    }
}

lazy_static! {
    static ref RECORD_STATE: Arc<Mutex<RecordState>> =
        Arc::new(Mutex::new(RecordState::new()));
}

// ── Windows screen capture + H264 encoding ────────────────────────────────────

/// Capture one frame of the app window client area. Returns (BGRA pixels, width, height).
/// Uses PrintWindow with PW_CLIENTONLY|PW_RENDERFULLCONTENT so WebView2 hardware-
/// accelerated content is captured correctly (plain BitBlt returns black for WebView2).
#[cfg(windows)]
unsafe fn capture_screen() -> Option<(Vec<u8>, u32, u32)> {
    // Find the app window by its title
    let title: Vec<u16> = "More AI by Trier OS\0".encode_utf16().collect();
    let hwnd = match FindWindowW(PCWSTR::null(), PCWSTR::from_raw(title.as_ptr())) {
        Ok(h) if !h.0.is_null() => h,
        _ => {
            eprintln!("[recording] app window not found");
            return None;
        }
    };

    // Get the client-area dimensions (excludes title bar / resize border)
    let mut rect = RECT::default();
    if GetClientRect(hwnd, &mut rect).is_err() {
        return None;
    }
    let raw_w = rect.right  - rect.left;
    let raw_h = rect.bottom - rect.top;
    // H.264 requires even dimensions
    let width  = (raw_w & !1) as u32;
    let height = (raw_h & !1) as u32;
    if width == 0 || height == 0 {
        return None;
    }

    let screen_dc = GetDC(None);
    if screen_dc.is_invalid() {
        return None;
    }

    let mem_dc     = CreateCompatibleDC(screen_dc);
    let bitmap     = CreateCompatibleBitmap(screen_dc, width as i32, height as i32);
    let old_bitmap = SelectObject(mem_dc, bitmap);

    // PW_CLIENTONLY (1) | PW_RENDERFULLCONTENT (2) = 3
    // PW_RENDERFULLCONTENT is required to capture DirectComposition/WebView2 layers
    let _ = PrintWindow(hwnd, mem_dc, PRINT_WINDOW_FLAGS(3));

    let mut bmi = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize:        std::mem::size_of::<BITMAPINFOHEADER>() as u32,
            biWidth:       width as i32,
            biHeight:      -(height as i32), // negative = top-down scan order
            biPlanes:      1,
            biBitCount:    32,
            biCompression: 0,
            biSizeImage:   width * height * 4,
            ..Default::default()
        },
        ..Default::default()
    };

    let mut pixels = vec![0u8; (width * height * 4) as usize];
    GetDIBits(
        mem_dc, bitmap, 0, height,
        Some(pixels.as_mut_ptr() as *mut _),
        &mut bmi,
        DIB_RGB_COLORS,
    );

    SelectObject(mem_dc, old_bitmap);
    let _ = DeleteObject(bitmap);
    let _ = DeleteDC(mem_dc);
    let _ = ReleaseDC(None, screen_dc);

    Some((pixels, width, height))
}

/// Convert BGRA (4 bytes/pixel) to NV12 (YUV420 semi-planar).
/// H.264 software encoder on Windows requires NV12 input.
fn bgra_to_nv12(bgra: &[u8], width: usize, height: usize) -> Vec<u8> {
    let mut nv12 = vec![0u8; width * height * 3 / 2];

    // Y plane
    for row in 0..height {
        for col in 0..width {
            let src = (row * width + col) * 4;
            let b = bgra[src]     as f32;
            let g = bgra[src + 1] as f32;
            let r = bgra[src + 2] as f32;
            nv12[row * width + col] =
                (16.0 + 0.257 * r + 0.504 * g + 0.098 * b).clamp(16.0, 235.0) as u8;
        }
    }

    // UV plane (interleaved U,V, 2×2 block average)
    let uv_base = width * height;
    for row in (0..height).step_by(2) {
        for col in (0..width).step_by(2) {
            let src = (row * width + col) * 4;
            let b = bgra[src]     as f32;
            let g = bgra[src + 1] as f32;
            let r = bgra[src + 2] as f32;
            let u = (128.0 - 0.148 * r - 0.291 * g + 0.439 * b).clamp(16.0, 240.0) as u8;
            let v = (128.0 + 0.439 * r - 0.368 * g - 0.071 * b).clamp(16.0, 240.0) as u8;
            let idx = uv_base + (row / 2) * width + col;
            nv12[idx]     = u;
            nv12[idx + 1] = v;
        }
    }

    nv12
}

/// Create and configure the MF SinkWriter targeting an MP4/H264 file.
/// Returns (sink_writer, video_stream_index).
#[cfg(windows)]
unsafe fn create_sink_writer(
    path: &str,
    width: u32,
    height: u32,
    fps: u32,
) -> Result<(IMFSinkWriter, u32), String> {
    MFStartup(MF_VERSION, MFSTARTUP_NOSOCKET)
        .map_err(|e| format!("MFStartup failed: {e}"))?;

    let sink: IMFSinkWriter = MFCreateSinkWriterFromURL(&HSTRING::from(path), None, None)
        .map_err(|e| format!("MFCreateSinkWriterFromURL failed: {e}"))?;

    // Output media type: H264
    let out_type: IMFMediaType = MFCreateMediaType()
        .map_err(|e| format!("MFCreateMediaType (out) failed: {e}"))?;
    out_type.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video)
        .map_err(|e| e.to_string())?;
    out_type.SetGUID(&MF_MT_SUBTYPE, &MFVideoFormat_H264)
        .map_err(|e| e.to_string())?;
    out_type.SetUINT32(&MF_MT_AVG_BITRATE, 4_000_000)
        .map_err(|e| e.to_string())?;
    out_type.SetUINT64(&MF_MT_FRAME_SIZE, pack64(width, height))
        .map_err(|e| e.to_string())?;
    out_type.SetUINT64(&MF_MT_FRAME_RATE, pack64(fps, 1))
        .map_err(|e| e.to_string())?;
    out_type.SetUINT32(&MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive.0 as u32)
        .map_err(|e| e.to_string())?;

    let stream_idx = sink.AddStream(&out_type)
        .map_err(|e| format!("AddStream failed: {e}"))?;

    // Input media type: NV12
    let in_type: IMFMediaType = MFCreateMediaType()
        .map_err(|e| format!("MFCreateMediaType (in) failed: {e}"))?;
    in_type.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video)
        .map_err(|e| e.to_string())?;
    in_type.SetGUID(&MF_MT_SUBTYPE, &MFVideoFormat_NV12)
        .map_err(|e| e.to_string())?;
    in_type.SetUINT64(&MF_MT_FRAME_SIZE, pack64(width, height))
        .map_err(|e| e.to_string())?;
    in_type.SetUINT64(&MF_MT_FRAME_RATE, pack64(fps, 1))
        .map_err(|e| e.to_string())?;

    sink.SetInputMediaType(stream_idx, &in_type, None)
        .map_err(|e| format!("SetInputMediaType failed: {e}"))?;
    sink.BeginWriting()
        .map_err(|e| format!("BeginWriting failed: {e}"))?;

    Ok((sink, stream_idx))
}

/// Write one NV12 frame to the sink writer.
#[cfg(windows)]
unsafe fn write_frame(
    sink: &IMFSinkWriter,
    stream_idx: u32,
    nv12: &[u8],
    timestamp_100ns: i64,
    duration_100ns: i64,
) -> Result<(), String> {
    let buf = MFCreateMemoryBuffer(nv12.len() as u32)
        .map_err(|e| format!("MFCreateMemoryBuffer failed: {e}"))?;

    let mut ptr = std::ptr::null_mut::<u8>();
    buf.Lock(&mut ptr, None, None)
        .map_err(|e| format!("Buffer lock failed: {e}"))?;
    std::ptr::copy_nonoverlapping(nv12.as_ptr(), ptr, nv12.len());
    buf.Unlock().map_err(|e| format!("Buffer unlock failed: {e}"))?;
    buf.SetCurrentLength(nv12.len() as u32)
        .map_err(|e| e.to_string())?;

    let sample = MFCreateSample().map_err(|e| format!("MFCreateSample failed: {e}"))?;
    sample.AddBuffer(&buf).map_err(|e| e.to_string())?;
    sample.SetSampleTime(timestamp_100ns).map_err(|e| e.to_string())?;
    sample.SetSampleDuration(duration_100ns).map_err(|e| e.to_string())?;

    sink.WriteSample(stream_idx, &sample)
        .map_err(|e| format!("WriteSample failed: {e}"))?;
    Ok(())
}

#[inline]
fn pack64(hi: u32, lo: u32) -> u64 {
    ((hi as u64) << 32) | (lo as u64)
}

// ── Recorder thread ────────────────────────────────────────────────────────────

#[cfg(windows)]
fn run_recorder(save_path: String, stop_flag: Arc<AtomicBool>, fps: u32) {
    unsafe {
        // MF requires COM initialisation on its thread
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);

        // Initial capture to learn exact screen dimensions
        let (first_frame, width, height) = match capture_screen() {
            Some(f) => f,
            None => {
                eprintln!("[recording] could not capture screen");
                CoUninitialize();
                return;
            }
        };

        let sink_result = create_sink_writer(&save_path, width, height, fps);
        let (sink, stream_idx) = match sink_result {
            Ok(s) => s,
            Err(e) => {
                eprintln!("[recording] sink writer setup failed: {e}");
                let _ = MFShutdown();
                CoUninitialize();
                return;
            }
        };

        let frame_duration_100ns = (10_000_000u64 / fps as u64) as i64;
        let frame_interval = std::time::Duration::from_nanos(1_000_000_000 / fps as u64);

        // Write the first frame (already captured above)
        let nv12 = bgra_to_nv12(&first_frame, width as usize, height as usize);
        if let Err(e) = write_frame(&sink, stream_idx, &nv12, 0, frame_duration_100ns) {
            eprintln!("[recording] first frame write error: {e}");
        }

        let mut frame_idx: i64 = 1;
        loop {
            if stop_flag.load(Ordering::Relaxed) {
                break;
            }

            let t0 = std::time::Instant::now();

            if let Some((pixels, w, h)) = capture_screen() {
                if w == width && h == height {
                    let nv12 = bgra_to_nv12(&pixels, width as usize, height as usize);
                    let ts = frame_idx * frame_duration_100ns;
                    if let Err(e) = write_frame(&sink, stream_idx, &nv12, ts, frame_duration_100ns) {
                        eprintln!("[recording] frame write error: {e}");
                        break;
                    }
                    frame_idx += 1;
                }
            }

            let elapsed = t0.elapsed();
            if elapsed < frame_interval {
                std::thread::sleep(frame_interval - elapsed);
            }
        }

        let _ = sink.Finalize();
        let _ = MFShutdown();
        CoUninitialize();
    }
}

#[cfg(not(windows))]
fn run_recorder(_save_path: String, _stop_flag: Arc<AtomicBool>, _fps: u32) {
    eprintln!("[recording] screen recording is only supported on Windows");
}

// ── Tauri commands ────────────────────────────────────────────────────────────

/// Begin screen recording. `save_path` is chosen by the frontend save-dialog before calling this.
#[tauri::command]
pub async fn start_recording(
    app: AppHandle,
    save_path: String,
) -> Result<(), String> {
    let mut st = RECORD_STATE.lock().unwrap();
    if st.active {
        return Err("Recording already active".to_string());
    }

    let stop_flag = Arc::new(AtomicBool::new(false));
    let flag_clone = Arc::clone(&stop_flag);
    let path_clone = save_path.clone();

    let thread = std::thread::spawn(move || {
        run_recorder(path_clone, flag_clone, 15); // 15 fps — good balance of size vs smoothness
    });

    st.active          = true;
    st.start_time      = Some(std::time::Instant::now());
    st.file_path       = Some(save_path.clone());
    st.stop_flag       = Some(stop_flag);
    st.recorder_thread = Some(thread);

    let _ = app.emit("recording:started", serde_json::json!({ "file_path": save_path }));
    Ok(())
}

#[tauri::command]
pub async fn stop_recording(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let (file_path, duration_s, stop_flag, recorder_thread);
    {
        let mut st = RECORD_STATE.lock().unwrap();
        if !st.active {
            return Ok(());
        }
        st.active    = false;
        file_path    = st.file_path.take().unwrap_or_default();
        duration_s   = st.start_time.map(|t| t.elapsed().as_secs()).unwrap_or(0);
        stop_flag    = st.stop_flag.take();
        recorder_thread = st.recorder_thread.take();
        st.start_time = None;
    }

    // Signal the recorder thread to stop and wait for it to finalise the MP4
    if let Some(flag) = stop_flag {
        flag.store(true, Ordering::Relaxed);
    }
    if let Some(t) = recorder_thread {
        tokio::task::spawn_blocking(move || { let _ = t.join(); }).await.ok();
    }

    // Real file size from disk
    let size_bytes = std::fs::metadata(&file_path)
        .map(|m| m.len() as i64)
        .unwrap_or(0);

    let recording_id = uuid::Uuid::new_v4().to_string();
    let now_str      = chrono::Utc::now().to_rfc3339();

    sqlx::query(
        "INSERT INTO p2p_recordings (recording_id, file_path, session_id, duration_s, size_bytes, created_at, edited)
         VALUES (?, ?, ?, ?, ?, ?, ?)"
    )
    .bind(&recording_id)
    .bind(&file_path)
    .bind::<Option<String>>(None)
    .bind(duration_s as i64)
    .bind(size_bytes)
    .bind(&now_str)
    .bind(0)
    .execute(&*state.pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;

    let _ = app.emit("recording:stopped", serde_json::json!({
        "file_path": file_path,
        "duration_s": duration_s,
        "size_bytes": size_bytes,
    }));
    Ok(())
}

#[tauri::command]
pub async fn get_recording_status() -> Result<serde_json::Value, String> {
    let st = RECORD_STATE.lock().unwrap();
    Ok(serde_json::json!({
        "active": st.active,
        "duration_s": st.start_time.map(|t| t.elapsed().as_secs()).unwrap_or(0),
        "file_path": st.file_path,
    }))
}

#[tauri::command]
pub async fn list_recordings(
    state: State<'_, AppState>,
) -> Result<Vec<RecordingInfo>, String> {
    let rows = sqlx::query(
        "SELECT recording_id, file_path, session_id, duration_s, size_bytes, created_at, edited, transcript, ai_analysis
         FROM p2p_recordings ORDER BY created_at DESC"
    )
    .fetch_all(&*state.pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;

    use sqlx::Row;
    Ok(rows.into_iter().map(|r| RecordingInfo {
        recording_id: r.get("recording_id"),
        file_path:    r.get("file_path"),
        session_id:   r.get("session_id"),
        duration_s:   r.get("duration_s"),
        size_bytes:   r.get("size_bytes"),
        created_at:   r.get("created_at"),
        edited:       r.get::<i64, _>("edited") != 0,
        transcript:   r.get("transcript"),
        ai_analysis:  r.get("ai_analysis"),
    }).collect())
}

// ── Stubs pending real implementation ────────────────────────────────────────

#[tauri::command]
pub async fn transcribe_recording(
    _state: State<'_, AppState>,
    _recording_id: String,
) -> Result<(), String> {
    Err("Transcription not yet implemented — requires Whisper integration".to_string())
}

#[tauri::command]
pub async fn analyze_recording(
    _state: State<'_, AppState>,
    _recording_id: String,
) -> Result<(), String> {
    Err("AI analysis not yet implemented".to_string())
}

#[tauri::command]
pub async fn generate_instrumental_track(
    _mood: String,
    _tempo: i32,
    _duration_s: Option<i32>,
) -> Result<String, String> {
    Err("Instrumental generation not yet implemented — requires ACE Step integration".to_string())
}

#[tauri::command]
pub async fn apply_video_edits(
    _app: AppHandle,
    _recording_id: String,
    _edits: serde_json::Value,
) -> Result<String, String> {
    Err("Video editing not yet implemented — requires ffmpeg pipeline".to_string())
}

#[tauri::command]
pub async fn export_highlight_clip(
    _recording_id: String,
    _start_ms: i32,
    _end_ms: i32,
    _vertical_crop: bool,
) -> Result<String, String> {
    Err("Clip export not yet implemented — requires ffmpeg pipeline".to_string())
}

#[tauri::command]
pub async fn export_audio_only(
    state: State<'_, AppState>,
    recording_id: String,
) -> Result<String, String> {
    use sqlx::Row;
    let row = sqlx::query("SELECT file_path FROM p2p_recordings WHERE recording_id = ?")
        .bind(&recording_id)
        .fetch_optional(&*state.pool)
        .await
        .map_err(|e| format!("DB error: {e}"))?
        .ok_or_else(|| "Recording not found".to_string())?;
    Ok(row.get("file_path"))
}

#[tauri::command]
pub async fn youtube_oauth_start(_app: AppHandle) -> Result<(), String> {
    Err("YouTube OAuth not yet implemented".to_string())
}

#[tauri::command]
pub async fn upload_to_youtube(
    _app: AppHandle,
    _file_path: String,
    _metadata: serde_json::Value,
) -> Result<(), String> {
    Err("YouTube upload not yet implemented".to_string())
}
