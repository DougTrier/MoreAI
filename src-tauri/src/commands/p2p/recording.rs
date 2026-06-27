// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

use crate::AppState;
use lazy_static::lazy_static;
use serde::{Deserialize, Serialize};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use tauri::{AppHandle, Emitter, Manager, State};

#[cfg(windows)]
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};

#[cfg(windows)]
use windows::{
    core::{HSTRING, PCWSTR},
    Win32::{
        Foundation::RECT,
        Graphics::Gdi::{
            CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC, GetDIBits,
            ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER, DIB_RGB_COLORS,
        },
        Media::MediaFoundation::{
            IMFMediaType, IMFSinkWriter, MFAudioFormat_AAC, MFAudioFormat_PCM, MFCreateMediaType,
            MFCreateMemoryBuffer, MFCreateSample, MFCreateSinkWriterFromURL, MFMediaType_Audio,
            MFMediaType_Video, MFShutdown, MFStartup, MFVideoFormat_H264, MFVideoFormat_NV12,
            MFVideoInterlace_Progressive, MFSTARTUP_NOSOCKET, MF_MT_AUDIO_AVG_BYTES_PER_SECOND,
            MF_MT_AUDIO_BITS_PER_SAMPLE, MF_MT_AUDIO_BLOCK_ALIGNMENT, MF_MT_AUDIO_NUM_CHANNELS,
            MF_MT_AUDIO_SAMPLES_PER_SECOND, MF_MT_AVG_BITRATE, MF_MT_FRAME_RATE, MF_MT_FRAME_SIZE,
            MF_MT_INTERLACE_MODE, MF_MT_MAJOR_TYPE, MF_MT_SUBTYPE, MF_VERSION,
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
    quality: String,
    stop_flag: Option<Arc<AtomicBool>>,
    recorder_thread: Option<std::thread::JoinHandle<()>>,
}

impl RecordState {
    fn new() -> Self {
        Self {
            active: false,
            start_time: None,
            file_path: None,
            quality: "high".to_string(),
            stop_flag: None,
            recorder_thread: None,
        }
    }
}

#[derive(Clone, Debug)]
struct RecordingProfile {
    quality: String,
    fps: u32,
    video_bitrate: u32,
    audio_sample_rate: u32,
    audio_channels: u32,
    audio_bitrate: u32,
}

fn recording_profile(quality: Option<&str>) -> RecordingProfile {
    match quality
        .unwrap_or("high")
        .trim()
        .to_ascii_lowercase()
        .as_str()
    {
        "compact" | "standard" => RecordingProfile {
            quality: "standard".to_string(),
            fps: 30,
            video_bitrate: 8_000_000,
            audio_sample_rate: 44_100,
            audio_channels: 2,
            audio_bitrate: 160_000,
        },
        "archive" | "max" | "maximum" => RecordingProfile {
            quality: "archive".to_string(),
            fps: 30,
            video_bitrate: 24_000_000,
            audio_sample_rate: 44_100,
            audio_channels: 2,
            audio_bitrate: 256_000,
        },
        _ => RecordingProfile {
            quality: "high".to_string(),
            fps: 30,
            video_bitrate: 14_000_000,
            audio_sample_rate: 44_100,
            audio_channels: 2,
            audio_bitrate: 192_000,
        },
    }
}

lazy_static! {
    static ref RECORD_STATE: Arc<Mutex<RecordState>> = Arc::new(Mutex::new(RecordState::new()));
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
    let raw_w = rect.right - rect.left;
    let raw_h = rect.bottom - rect.top;
    // H.264 requires even dimensions
    let width = (raw_w & !1) as u32;
    let height = (raw_h & !1) as u32;
    if width == 0 || height == 0 {
        return None;
    }

    let screen_dc = GetDC(None);
    if screen_dc.is_invalid() {
        return None;
    }

    let mem_dc = CreateCompatibleDC(screen_dc);
    let bitmap = CreateCompatibleBitmap(screen_dc, width as i32, height as i32);
    let old_bitmap = SelectObject(mem_dc, bitmap);

    // PW_CLIENTONLY (1) | PW_RENDERFULLCONTENT (2) = 3
    // PW_RENDERFULLCONTENT is required to capture DirectComposition/WebView2 layers
    let _ = PrintWindow(hwnd, mem_dc, PRINT_WINDOW_FLAGS(3));

    let mut bmi = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: width as i32,
            biHeight: -(height as i32), // negative = top-down scan order
            biPlanes: 1,
            biBitCount: 32,
            biCompression: 0,
            biSizeImage: width * height * 4,
            ..Default::default()
        },
        ..Default::default()
    };

    let mut pixels = vec![0u8; (width * height * 4) as usize];
    GetDIBits(
        mem_dc,
        bitmap,
        0,
        height,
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
            let b = bgra[src] as f32;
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
            let b = bgra[src] as f32;
            let g = bgra[src + 1] as f32;
            let r = bgra[src + 2] as f32;
            let u = (128.0 - 0.148 * r - 0.291 * g + 0.439 * b).clamp(16.0, 240.0) as u8;
            let v = (128.0 + 0.439 * r - 0.368 * g - 0.071 * b).clamp(16.0, 240.0) as u8;
            let idx = uv_base + (row / 2) * width + col;
            nv12[idx] = u;
            nv12[idx + 1] = v;
        }
    }

    nv12
}

#[cfg(windows)]
#[derive(Clone, Copy, Debug)]
struct AudioCaptureStatus {
    mic_active: bool,
    system_active: bool,
}

#[cfg(windows)]
struct AudioCaptureRuntime {
    mic_buffer: Arc<Mutex<Vec<f32>>>,
    system_buffer: Arc<Mutex<Vec<f32>>>,
    streams: Vec<cpal::Stream>,
    status: AudioCaptureStatus,
}

#[cfg(windows)]
impl AudioCaptureRuntime {
    fn stream_count(&self) -> usize {
        self.streams.len()
    }
}

#[cfg(windows)]
fn push_resampled_stereo<T, F>(
    data: &[T],
    source_channels: usize,
    source_sample_rate: u32,
    target_sample_rate: u32,
    dest: &Arc<Mutex<Vec<f32>>>,
    sample_to_f32: F,
) where
    T: Copy,
    F: Fn(T) -> f32,
{
    let source_channels = source_channels.max(1);
    let source_frames = data.len() / source_channels;
    if source_frames == 0 || source_sample_rate == 0 || target_sample_rate == 0 {
        return;
    }

    let step = (source_sample_rate as f64 / target_sample_rate as f64).max(0.000_001);
    let mut pos = 0.0_f64;
    let mut converted = Vec::with_capacity(((source_frames as f64 / step).ceil() as usize + 1) * 2);
    while (pos as usize) < source_frames {
        let frame = pos as usize;
        let base = frame * source_channels;
        let left = sample_to_f32(data[base]).clamp(-1.0, 1.0);
        let right = if source_channels > 1 && base + 1 < data.len() {
            sample_to_f32(data[base + 1]).clamp(-1.0, 1.0)
        } else {
            left
        };
        converted.push(left);
        converted.push(right);
        pos += step;
    }

    if let Ok(mut buffer) = dest.lock() {
        buffer.extend(converted);

        // Keep callbacks bounded if recording stalls or the writer falls behind.
        let max_samples = target_sample_rate as usize * 2 * 6;
        if buffer.len() > max_samples {
            let keep_samples = target_sample_rate as usize * 2 * 2;
            let drop_samples = buffer.len().saturating_sub(keep_samples);
            buffer.drain(..drop_samples);
        }
    }
}

#[cfg(windows)]
fn build_stereo_capture_stream(
    device: cpal::Device,
    config: cpal::SupportedStreamConfig,
    target_sample_rate: u32,
    label: &'static str,
    dest: Arc<Mutex<Vec<f32>>>,
) -> Option<cpal::Stream> {
    let source_sample_rate = config.sample_rate();
    let source_channels = config.channels() as usize;
    let sample_format = config.sample_format();
    let stream_config: cpal::StreamConfig = config.into();
    let error_label = label.to_string();

    let stream_result = match sample_format {
        cpal::SampleFormat::F32 => {
            let dest = Arc::clone(&dest);
            device.build_input_stream(
                &stream_config,
                move |data: &[f32], _| {
                    push_resampled_stereo(
                        data,
                        source_channels,
                        source_sample_rate,
                        target_sample_rate,
                        &dest,
                        |sample| sample,
                    );
                },
                move |err| eprintln!("[recording] {error_label} audio stream error: {err}"),
                None,
            )
        }
        cpal::SampleFormat::F64 => {
            let dest = Arc::clone(&dest);
            device.build_input_stream(
                &stream_config,
                move |data: &[f64], _| {
                    push_resampled_stereo(
                        data,
                        source_channels,
                        source_sample_rate,
                        target_sample_rate,
                        &dest,
                        |sample| sample as f32,
                    );
                },
                move |err| eprintln!("[recording] {error_label} audio stream error: {err}"),
                None,
            )
        }
        cpal::SampleFormat::I8 => {
            let dest = Arc::clone(&dest);
            device.build_input_stream(
                &stream_config,
                move |data: &[i8], _| {
                    push_resampled_stereo(
                        data,
                        source_channels,
                        source_sample_rate,
                        target_sample_rate,
                        &dest,
                        |sample| sample as f32 / 128.0,
                    );
                },
                move |err| eprintln!("[recording] {error_label} audio stream error: {err}"),
                None,
            )
        }
        cpal::SampleFormat::I16 => {
            let dest = Arc::clone(&dest);
            device.build_input_stream(
                &stream_config,
                move |data: &[i16], _| {
                    push_resampled_stereo(
                        data,
                        source_channels,
                        source_sample_rate,
                        target_sample_rate,
                        &dest,
                        |sample| sample as f32 / 32_768.0,
                    );
                },
                move |err| eprintln!("[recording] {error_label} audio stream error: {err}"),
                None,
            )
        }
        cpal::SampleFormat::I32 => {
            let dest = Arc::clone(&dest);
            device.build_input_stream(
                &stream_config,
                move |data: &[i32], _| {
                    push_resampled_stereo(
                        data,
                        source_channels,
                        source_sample_rate,
                        target_sample_rate,
                        &dest,
                        |sample| sample as f32 / 2_147_483_648.0,
                    );
                },
                move |err| eprintln!("[recording] {error_label} audio stream error: {err}"),
                None,
            )
        }
        cpal::SampleFormat::U8 => {
            let dest = Arc::clone(&dest);
            device.build_input_stream(
                &stream_config,
                move |data: &[u8], _| {
                    push_resampled_stereo(
                        data,
                        source_channels,
                        source_sample_rate,
                        target_sample_rate,
                        &dest,
                        |sample| (sample as f32 - 128.0) / 128.0,
                    );
                },
                move |err| eprintln!("[recording] {error_label} audio stream error: {err}"),
                None,
            )
        }
        cpal::SampleFormat::U16 => {
            let dest = Arc::clone(&dest);
            device.build_input_stream(
                &stream_config,
                move |data: &[u16], _| {
                    push_resampled_stereo(
                        data,
                        source_channels,
                        source_sample_rate,
                        target_sample_rate,
                        &dest,
                        |sample| (sample as f32 - 32_768.0) / 32_768.0,
                    );
                },
                move |err| eprintln!("[recording] {error_label} audio stream error: {err}"),
                None,
            )
        }
        cpal::SampleFormat::U32 => {
            let dest = Arc::clone(&dest);
            device.build_input_stream(
                &stream_config,
                move |data: &[u32], _| {
                    push_resampled_stereo(
                        data,
                        source_channels,
                        source_sample_rate,
                        target_sample_rate,
                        &dest,
                        |sample| (sample as f32 - 2_147_483_648.0) / 2_147_483_648.0,
                    );
                },
                move |err| eprintln!("[recording] {error_label} audio stream error: {err}"),
                None,
            )
        }
        other => {
            eprintln!("[recording] {label} audio sample format is unsupported: {other:?}");
            return None;
        }
    };

    match stream_result {
        Ok(stream) => match stream.play() {
            Ok(()) => Some(stream),
            Err(err) => {
                eprintln!("[recording] could not start {label} audio stream: {err}");
                None
            }
        },
        Err(err) => {
            eprintln!("[recording] could not build {label} audio stream: {err}");
            None
        }
    }
}

#[cfg(windows)]
fn start_audio_capture(target_sample_rate: u32) -> AudioCaptureRuntime {
    let host = cpal::default_host();
    let mic_buffer = Arc::new(Mutex::new(Vec::new()));
    let system_buffer = Arc::new(Mutex::new(Vec::new()));
    let mut streams = Vec::new();

    let mic_stream = host.default_input_device().and_then(|device| {
        let config = device.default_input_config().ok()?;
        build_stereo_capture_stream(
            device,
            config,
            target_sample_rate,
            "microphone",
            Arc::clone(&mic_buffer),
        )
    });
    let mic_active = mic_stream.is_some();
    if let Some(stream) = mic_stream {
        streams.push(stream);
    }

    // CPAL's WASAPI backend can capture output-device loopback by opening an
    // input stream on the default output device. If a driver refuses loopback,
    // the recorder still keeps the mic stream and writes a valid AAC track.
    let system_stream = host.default_output_device().and_then(|device| {
        let config = device.default_output_config().ok()?;
        build_stereo_capture_stream(
            device,
            config,
            target_sample_rate,
            "system output",
            Arc::clone(&system_buffer),
        )
    });
    let system_active = system_stream.is_some();
    if let Some(stream) = system_stream {
        streams.push(stream);
    }

    AudioCaptureRuntime {
        mic_buffer,
        system_buffer,
        streams,
        status: AudioCaptureStatus {
            mic_active,
            system_active,
        },
    }
}

#[cfg(windows)]
fn drain_audio_samples(buffer: &Arc<Mutex<Vec<f32>>>, sample_count: usize) -> Vec<f32> {
    let mut out = vec![0.0_f32; sample_count];
    if let Ok(mut locked) = buffer.lock() {
        let take = sample_count.min(locked.len());
        out[..take].copy_from_slice(&locked[..take]);
        locked.drain(..take);
    }
    out
}

#[cfg(windows)]
fn soft_limit(sample: f32) -> f32 {
    let scaled = sample * 0.9;
    (scaled / (1.0 + scaled.abs() * 0.25)).clamp(-1.0, 1.0)
}

#[cfg(windows)]
fn mix_audio_chunk(runtime: &AudioCaptureRuntime, frame_count: usize) -> Vec<i16> {
    let sample_count = frame_count * 2;
    let mic = if runtime.status.mic_active {
        drain_audio_samples(&runtime.mic_buffer, sample_count)
    } else {
        vec![0.0; sample_count]
    };
    let system = if runtime.status.system_active {
        drain_audio_samples(&runtime.system_buffer, sample_count)
    } else {
        vec![0.0; sample_count]
    };

    (0..sample_count)
        .map(|idx| {
            let mixed = if runtime.status.mic_active && runtime.status.system_active {
                system[idx] + mic[idx]
            } else if runtime.status.system_active {
                system[idx]
            } else if runtime.status.mic_active {
                mic[idx]
            } else {
                0.0
            };
            (soft_limit(mixed) * i16::MAX as f32) as i16
        })
        .collect()
}

/// Create and configure the MF SinkWriter targeting an MP4/H264 file.
/// Returns (sink_writer, video_stream_index, audio_stream_index).
#[cfg(windows)]
unsafe fn create_sink_writer(
    path: &str,
    width: u32,
    height: u32,
    fps: u32,
    video_bitrate: u32,
    audio_sample_rate: u32,
    audio_channels: u32,
    audio_bitrate: u32,
) -> Result<(IMFSinkWriter, u32, u32), String> {
    MFStartup(MF_VERSION, MFSTARTUP_NOSOCKET).map_err(|e| format!("MFStartup failed: {e}"))?;

    let sink: IMFSinkWriter = MFCreateSinkWriterFromURL(&HSTRING::from(path), None, None)
        .map_err(|e| format!("MFCreateSinkWriterFromURL failed: {e}"))?;

    // Output media type: H264
    let out_type: IMFMediaType =
        MFCreateMediaType().map_err(|e| format!("MFCreateMediaType (out) failed: {e}"))?;
    out_type
        .SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video)
        .map_err(|e| e.to_string())?;
    out_type
        .SetGUID(&MF_MT_SUBTYPE, &MFVideoFormat_H264)
        .map_err(|e| e.to_string())?;
    out_type
        .SetUINT32(&MF_MT_AVG_BITRATE, video_bitrate)
        .map_err(|e| e.to_string())?;
    out_type
        .SetUINT64(&MF_MT_FRAME_SIZE, pack64(width, height))
        .map_err(|e| e.to_string())?;
    out_type
        .SetUINT64(&MF_MT_FRAME_RATE, pack64(fps, 1))
        .map_err(|e| e.to_string())?;
    out_type
        .SetUINT32(&MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive.0 as u32)
        .map_err(|e| e.to_string())?;

    let stream_idx = sink
        .AddStream(&out_type)
        .map_err(|e| format!("AddStream failed: {e}"))?;

    // Output media type: AAC stereo audio
    let audio_out_type: IMFMediaType =
        MFCreateMediaType().map_err(|e| format!("MFCreateMediaType (audio out) failed: {e}"))?;
    audio_out_type
        .SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Audio)
        .map_err(|e| e.to_string())?;
    audio_out_type
        .SetGUID(&MF_MT_SUBTYPE, &MFAudioFormat_AAC)
        .map_err(|e| e.to_string())?;
    audio_out_type
        .SetUINT32(&MF_MT_AUDIO_BITS_PER_SAMPLE, 16)
        .map_err(|e| e.to_string())?;
    audio_out_type
        .SetUINT32(&MF_MT_AUDIO_SAMPLES_PER_SECOND, audio_sample_rate)
        .map_err(|e| e.to_string())?;
    audio_out_type
        .SetUINT32(&MF_MT_AUDIO_NUM_CHANNELS, audio_channels)
        .map_err(|e| e.to_string())?;
    audio_out_type
        .SetUINT32(&MF_MT_AUDIO_AVG_BYTES_PER_SECOND, audio_bitrate / 8)
        .map_err(|e| e.to_string())?;
    audio_out_type
        .SetUINT32(&MF_MT_AVG_BITRATE, audio_bitrate)
        .map_err(|e| e.to_string())?;
    audio_out_type
        .SetUINT32(&MF_MT_AUDIO_BLOCK_ALIGNMENT, 1)
        .map_err(|e| e.to_string())?;

    let audio_stream_idx = sink
        .AddStream(&audio_out_type)
        .map_err(|e| format!("Add audio stream failed: {e}"))?;

    // Input media type: NV12
    let in_type: IMFMediaType =
        MFCreateMediaType().map_err(|e| format!("MFCreateMediaType (in) failed: {e}"))?;
    in_type
        .SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video)
        .map_err(|e| e.to_string())?;
    in_type
        .SetGUID(&MF_MT_SUBTYPE, &MFVideoFormat_NV12)
        .map_err(|e| e.to_string())?;
    in_type
        .SetUINT64(&MF_MT_FRAME_SIZE, pack64(width, height))
        .map_err(|e| e.to_string())?;
    in_type
        .SetUINT64(&MF_MT_FRAME_RATE, pack64(fps, 1))
        .map_err(|e| e.to_string())?;

    sink.SetInputMediaType(stream_idx, &in_type, None)
        .map_err(|e| format!("SetInputMediaType failed: {e}"))?;

    // Input media type: interleaved 16-bit stereo PCM.
    let audio_in_type: IMFMediaType =
        MFCreateMediaType().map_err(|e| format!("MFCreateMediaType (audio in) failed: {e}"))?;
    audio_in_type
        .SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Audio)
        .map_err(|e| e.to_string())?;
    audio_in_type
        .SetGUID(&MF_MT_SUBTYPE, &MFAudioFormat_PCM)
        .map_err(|e| e.to_string())?;
    audio_in_type
        .SetUINT32(&MF_MT_AUDIO_BITS_PER_SAMPLE, 16)
        .map_err(|e| e.to_string())?;
    audio_in_type
        .SetUINT32(&MF_MT_AUDIO_SAMPLES_PER_SECOND, audio_sample_rate)
        .map_err(|e| e.to_string())?;
    audio_in_type
        .SetUINT32(&MF_MT_AUDIO_NUM_CHANNELS, audio_channels)
        .map_err(|e| e.to_string())?;
    audio_in_type
        .SetUINT32(
            &MF_MT_AUDIO_AVG_BYTES_PER_SECOND,
            audio_sample_rate * audio_channels * 2,
        )
        .map_err(|e| e.to_string())?;
    audio_in_type
        .SetUINT32(&MF_MT_AUDIO_BLOCK_ALIGNMENT, audio_channels * 2)
        .map_err(|e| e.to_string())?;

    sink.SetInputMediaType(audio_stream_idx, &audio_in_type, None)
        .map_err(|e| format!("Set audio input media type failed: {e}"))?;
    sink.BeginWriting()
        .map_err(|e| format!("BeginWriting failed: {e}"))?;

    Ok((sink, stream_idx, audio_stream_idx))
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
    let frame_len = u32::try_from(nv12.len())
        .map_err(|_| "Frame buffer exceeds 4 GB — refusing to encode".to_string())?;
    let buf = MFCreateMemoryBuffer(frame_len)
        .map_err(|e| format!("MFCreateMemoryBuffer failed: {e}"))?;

    let mut ptr = std::ptr::null_mut::<u8>();
    buf.Lock(&mut ptr, None, None)
        .map_err(|e| format!("Buffer lock failed: {e}"))?;
    std::ptr::copy_nonoverlapping(nv12.as_ptr(), ptr, nv12.len());
    buf.Unlock()
        .map_err(|e| format!("Buffer unlock failed: {e}"))?;
    buf.SetCurrentLength(frame_len)
        .map_err(|e| e.to_string())?;

    let sample = MFCreateSample().map_err(|e| format!("MFCreateSample failed: {e}"))?;
    sample.AddBuffer(&buf).map_err(|e| e.to_string())?;
    sample
        .SetSampleTime(timestamp_100ns)
        .map_err(|e| e.to_string())?;
    sample
        .SetSampleDuration(duration_100ns)
        .map_err(|e| e.to_string())?;

    sink.WriteSample(stream_idx, &sample)
        .map_err(|e| format!("WriteSample failed: {e}"))?;
    Ok(())
}

/// Write one interleaved stereo PCM chunk to the sink writer.
#[cfg(windows)]
unsafe fn write_audio_sample(
    sink: &IMFSinkWriter,
    stream_idx: u32,
    pcm: &[i16],
    timestamp_100ns: i64,
    duration_100ns: i64,
) -> Result<(), String> {
    let byte_len = pcm.len() * 2;
    let byte_len_u32 = u32::try_from(byte_len)
        .map_err(|_| "Audio buffer exceeds 4 GB — refusing to encode".to_string())?;
    let buf = MFCreateMemoryBuffer(byte_len_u32)
        .map_err(|e| format!("MFCreateMemoryBuffer audio failed: {e}"))?;

    let mut ptr = std::ptr::null_mut::<u8>();
    buf.Lock(&mut ptr, None, None)
        .map_err(|e| format!("Audio buffer lock failed: {e}"))?;
    std::ptr::copy_nonoverlapping(pcm.as_ptr() as *const u8, ptr, byte_len);
    buf.Unlock()
        .map_err(|e| format!("Audio buffer unlock failed: {e}"))?;
    buf.SetCurrentLength(byte_len_u32)
        .map_err(|e| e.to_string())?;

    let sample = MFCreateSample().map_err(|e| format!("MFCreateSample audio failed: {e}"))?;
    sample.AddBuffer(&buf).map_err(|e| e.to_string())?;
    sample
        .SetSampleTime(timestamp_100ns)
        .map_err(|e| e.to_string())?;
    sample
        .SetSampleDuration(duration_100ns)
        .map_err(|e| e.to_string())?;

    sink.WriteSample(stream_idx, &sample)
        .map_err(|e| format!("Write audio sample failed: {e}"))?;
    Ok(())
}

#[inline]
fn pack64(hi: u32, lo: u32) -> u64 {
    ((hi as u64) << 32) | (lo as u64)
}

// ── Recorder thread ────────────────────────────────────────────────────────────

#[cfg(windows)]
fn run_recorder(
    app: AppHandle,
    save_path: String,
    stop_flag: Arc<AtomicBool>,
    profile: RecordingProfile,
) {
    unsafe {
        // MF requires COM initialisation on its thread
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);

        let audio_runtime = start_audio_capture(profile.audio_sample_rate);
        eprintln!(
            "[recording] audio capture: mic={}, system={}, streams={}",
            audio_runtime.status.mic_active,
            audio_runtime.status.system_active,
            audio_runtime.stream_count()
        );
        let _ = app.emit(
            "recording:audio-status",
            serde_json::json!({
                "mic": audio_runtime.status.mic_active,
                "system": audio_runtime.status.system_active,
                "sample_rate": profile.audio_sample_rate,
                "channels": profile.audio_channels,
                "bitrate": profile.audio_bitrate,
            }),
        );

        // Initial capture to learn exact screen dimensions
        let (first_frame, width, height) = match capture_screen() {
            Some(f) => f,
            None => {
                eprintln!("[recording] could not capture screen");
                CoUninitialize();
                return;
            }
        };

        let fps = profile.fps;
        let sink_result = create_sink_writer(
            &save_path,
            width,
            height,
            fps,
            profile.video_bitrate,
            profile.audio_sample_rate,
            profile.audio_channels,
            profile.audio_bitrate,
        );
        let (sink, stream_idx, audio_stream_idx) = match sink_result {
            Ok(s) => s,
            Err(e) => {
                eprintln!("[recording] sink writer setup failed: {e}");
                // Reset state so a new recording can be started without restarting the app.
                if let Ok(mut st) = RECORD_STATE.lock() {
                    st.active = false;
                    st.file_path = None;
                    st.start_time = None;
                    st.stop_flag = None;
                }
                let _ = app.emit("recording:error", serde_json::json!({ "error": e }));
                let _ = MFShutdown();
                CoUninitialize();
                return;
            }
        };

        let frame_duration_100ns = (10_000_000u64 / fps as u64) as i64;
        let frame_interval = std::time::Duration::from_nanos(1_000_000_000 / fps as u64);
        let audio_frames_per_video_frame = (profile.audio_sample_rate / fps).max(1) as usize;
        let audio_duration_100ns = (audio_frames_per_video_frame as i64 * 10_000_000i64)
            / profile.audio_sample_rate as i64;

        // Write the first frame (already captured above)
        let nv12 = bgra_to_nv12(&first_frame, width as usize, height as usize);
        if let Err(e) = write_frame(&sink, stream_idx, &nv12, 0, frame_duration_100ns) {
            eprintln!("[recording] first frame write error: {e}");
        }
        let first_audio = mix_audio_chunk(&audio_runtime, audio_frames_per_video_frame);
        if let Err(e) = write_audio_sample(
            &sink,
            audio_stream_idx,
            &first_audio,
            0,
            audio_duration_100ns,
        ) {
            eprintln!("[recording] first audio write error: {e}");
        }

        let mut frame_idx: i64 = 1;
        let mut audio_frame_idx: i64 = audio_frames_per_video_frame as i64;
        loop {
            if stop_flag.load(Ordering::Relaxed) {
                break;
            }

            let t0 = std::time::Instant::now();

            if let Some((pixels, w, h)) = capture_screen() {
                if w == width && h == height {
                    let nv12 = bgra_to_nv12(&pixels, width as usize, height as usize);
                    let ts = frame_idx * frame_duration_100ns;
                    if let Err(e) = write_frame(&sink, stream_idx, &nv12, ts, frame_duration_100ns)
                    {
                        eprintln!("[recording] frame write error: {e}");
                        break;
                    }

                    let audio_pcm = mix_audio_chunk(&audio_runtime, audio_frames_per_video_frame);
                    let audio_ts =
                        (audio_frame_idx * 10_000_000i64) / profile.audio_sample_rate as i64;
                    if let Err(e) = write_audio_sample(
                        &sink,
                        audio_stream_idx,
                        &audio_pcm,
                        audio_ts,
                        audio_duration_100ns,
                    ) {
                        eprintln!("[recording] audio write error: {e}");
                        break;
                    }
                    audio_frame_idx += audio_frames_per_video_frame as i64;
                    frame_idx += 1;
                }
            }

            let elapsed = t0.elapsed();
            if elapsed < frame_interval {
                std::thread::sleep(frame_interval - elapsed);
            }
        }

        drop(audio_runtime);
        let _ = sink.Finalize();
        let _ = MFShutdown();
        CoUninitialize();
    }
}

#[cfg(not(windows))]
fn run_recorder(
    _app: AppHandle,
    _save_path: String,
    _stop_flag: Arc<AtomicBool>,
    _profile: RecordingProfile,
) {
    eprintln!("[recording] screen recording is only supported on Windows");
}

// ── Tauri commands ────────────────────────────────────────────────────────────

/// Begin screen recording. `save_path` is chosen by the frontend save-dialog before calling this.
#[tauri::command]
pub async fn start_recording(
    app: AppHandle,
    save_path: String,
    quality: Option<String>,
) -> Result<(), String> {
    let mut st = RECORD_STATE
        .lock()
        .map_err(|_| "recording state mutex poisoned".to_string())?;
    if st.active {
        return Err("Recording already active".to_string());
    }

    let stop_flag = Arc::new(AtomicBool::new(false));
    let flag_clone = Arc::clone(&stop_flag);
    let path_clone = save_path.clone();
    let profile = recording_profile(quality.as_deref());
    let profile_for_thread = profile.clone();
    let app_for_thread = app.clone();

    let thread = std::thread::spawn(move || {
        run_recorder(app_for_thread, path_clone, flag_clone, profile_for_thread);
    });

    st.active = true;
    st.start_time = Some(std::time::Instant::now());
    st.file_path = Some(save_path.clone());
    st.quality = profile.quality.clone();
    st.stop_flag = Some(stop_flag);
    st.recorder_thread = Some(thread);

    let _ = app.emit(
        "recording:started",
        serde_json::json!({
            "file_path": save_path,
            "quality": profile.quality,
            "fps": profile.fps,
            "video_bitrate": profile.video_bitrate,
            "audio": "system_output_plus_microphone",
            "audio_sample_rate": profile.audio_sample_rate,
            "audio_channels": profile.audio_channels,
            "audio_bitrate": profile.audio_bitrate,
        }),
    );
    Ok(())
}

#[tauri::command]
pub async fn stop_recording(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    let (file_path, duration_s, stop_flag, recorder_thread);
    {
        let mut st = RECORD_STATE
            .lock()
            .map_err(|_| "recording state mutex poisoned".to_string())?;
        if !st.active {
            return Ok(());
        }
        st.active = false;
        file_path = st.file_path.take().unwrap_or_default();
        duration_s = st.start_time.map(|t| t.elapsed().as_secs()).unwrap_or(0);
        stop_flag = st.stop_flag.take();
        recorder_thread = st.recorder_thread.take();
        st.start_time = None;
    }

    // Signal the recorder thread to stop and wait for it to finalise the MP4
    if let Some(flag) = stop_flag {
        flag.store(true, Ordering::Relaxed);
    }
    if let Some(t) = recorder_thread {
        tokio::task::spawn_blocking(move || {
            let _ = t.join();
        })
        .await
        .ok();
    }

    // Real file size from disk
    let size_bytes = std::fs::metadata(&file_path)
        .map(|m| m.len() as i64)
        .unwrap_or(0);

    let recording_id = uuid::Uuid::new_v4().to_string();
    let now_str = chrono::Utc::now().to_rfc3339();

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

    let _ = app.emit(
        "recording:stopped",
        serde_json::json!({
            "file_path": file_path,
            "duration_s": duration_s,
            "size_bytes": size_bytes,
        }),
    );
    Ok(())
}

#[tauri::command]
pub async fn get_recording_status() -> Result<serde_json::Value, String> {
    let st = RECORD_STATE
        .lock()
        .map_err(|_| "recording state mutex poisoned".to_string())?;
    Ok(serde_json::json!({
        "active": st.active,
        "duration_s": st.start_time.map(|t| t.elapsed().as_secs()).unwrap_or(0),
        "file_path": st.file_path,
        "quality": st.quality,
    }))
}

/// Import an external video file into the editor by registering it in p2p_recordings.
/// Duration is probed via FFmpeg if available; falls back to 0.
#[tauri::command]
pub async fn import_video_file(
    state: State<'_, AppState>,
    file_path: String,
) -> Result<RecordingInfo, String> {
    use std::path::Path;

    let path = Path::new(&file_path);
    if !path.exists() {
        return Err(format!("File not found: {file_path}"));
    }

    let meta = std::fs::metadata(path).map_err(|e| format!("Cannot read file: {e}"))?;
    let size_bytes = meta.len() as i64;

    // Probe duration with FFmpeg if available
    let duration_s = probe_video_duration(&file_path).await.unwrap_or(0);

    let recording_id = uuid::Uuid::new_v4().to_string();
    let created_at = chrono::Local::now().to_rfc3339();

    sqlx::query(
        "INSERT INTO p2p_recordings (recording_id, file_path, session_id, duration_s, size_bytes, created_at, edited)
         VALUES (?, ?, NULL, ?, ?, ?, 0)"
    )
    .bind(&recording_id)
    .bind(&file_path)
    .bind(duration_s)
    .bind(size_bytes)
    .bind(&created_at)
    .execute(&*state.pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;

    Ok(RecordingInfo {
        recording_id,
        file_path,
        session_id: None,
        duration_s,
        size_bytes,
        created_at,
        edited: false,
        transcript: None,
        ai_analysis: None,
    })
}

/// Probe video duration in seconds using FFmpeg.
async fn probe_video_duration(file_path: &str) -> Option<i64> {
    let ffmpeg = find_ffmpeg()?;
    // Use ffprobe if available; fall back to ffmpeg -i
    let probe_exe = ffmpeg.parent()?.join(if cfg!(windows) {
        "ffprobe.exe"
    } else {
        "ffprobe"
    });

    let args = if probe_exe.exists() {
        vec![
            "-v".to_string(),
            "quiet".to_string(),
            "-show_entries".to_string(),
            "format=duration".to_string(),
            "-of".to_string(),
            "csv=p=0".to_string(),
            file_path.to_string(),
        ]
    } else {
        // Fallback: ffmpeg -i file 2>&1 and parse "Duration: HH:MM:SS"
        return probe_duration_via_ffmpeg_stderr(&find_ffmpeg()?, file_path).await;
    };

    let mut command = tokio::process::Command::new(&probe_exe);
    crate::commands::process_utils::hide_window_tokio(&mut command);
    let out = command.args(&args).output().await.ok()?;

    let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
    s.parse::<f64>().ok().map(|f| f as i64)
}

async fn probe_duration_via_ffmpeg_stderr(
    ffmpeg: &std::path::Path,
    file_path: &str,
) -> Option<i64> {
    let mut command = tokio::process::Command::new(ffmpeg);
    crate::commands::process_utils::hide_window_tokio(&mut command);
    let out = command.args(["-i", file_path]).output().await.ok()?;
    let stderr = String::from_utf8_lossy(&out.stderr);
    for line in stderr.lines() {
        if line.contains("Duration:") {
            // "  Duration: HH:MM:SS.FF, start: ..."
            if let Some(idx) = line.find("Duration:") {
                let ts = line[idx + 9..].trim().split(',').next()?.trim();
                if let Some(secs) = parse_ffmpeg_time_secs(ts) {
                    return Some(secs as i64);
                }
            }
        }
    }
    None
}

#[tauri::command]
pub async fn list_recordings(state: State<'_, AppState>) -> Result<Vec<RecordingInfo>, String> {
    let rows = sqlx::query(
        "SELECT recording_id, file_path, session_id, duration_s, size_bytes, created_at, edited, transcript, ai_analysis
         FROM p2p_recordings ORDER BY created_at DESC"
    )
    .fetch_all(&*state.pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;

    use sqlx::Row;
    Ok(rows
        .into_iter()
        .map(|r| RecordingInfo {
            recording_id: r.get("recording_id"),
            file_path: r.get("file_path"),
            session_id: r.get("session_id"),
            duration_s: r.get("duration_s"),
            size_bytes: r.get("size_bytes"),
            created_at: r.get("created_at"),
            edited: r.get::<i64, _>("edited") != 0,
            transcript: r.get("transcript"),
            ai_analysis: r.get("ai_analysis"),
        })
        .collect())
}

/// Remove a recording from the list without touching the file on disk.
#[tauri::command]
pub async fn remove_recording(
    state: State<'_, AppState>,
    recording_id: String,
) -> Result<(), String> {
    sqlx::query("DELETE FROM p2p_recordings WHERE recording_id = ?")
        .bind(&recording_id)
        .execute(&*state.pool)
        .await
        .map_err(|e| format!("DB error: {e}"))?;
    Ok(())
}

// ── FFmpeg render backend (12-A-1) ───────────────────────────────────────────

/// Managed download location — `~/.more_ai/ffmpeg/ffmpeg.exe`
fn managed_ffmpeg_dir() -> Option<std::path::PathBuf> {
    dirs::home_dir().map(|h| h.join(".more_ai").join("ffmpeg"))
}

fn managed_ffmpeg_exe() -> Option<std::path::PathBuf> {
    managed_ffmpeg_dir().map(|d| d.join("ffmpeg.exe"))
}

fn bundled_ffmpeg_exe(app: &AppHandle) -> Option<std::path::PathBuf> {
    let res = app.path().resource_dir().ok()?;
    let exe_name = if cfg!(windows) {
        "ffmpeg.exe"
    } else {
        "ffmpeg"
    };
    let candidates = [
        res.join(exe_name),
        res.join("ffmpeg").join(exe_name),
        res.join("bin").join(exe_name),
    ];
    candidates.into_iter().find(|p| p.exists())
}

fn find_ffmpeg() -> Option<std::path::PathBuf> {
    // 1. Managed download location (installed by ensure_ffmpeg_ready)
    if let Some(p) = managed_ffmpeg_exe() {
        if p.exists() {
            return Some(p);
        }
    }
    // 2. System PATH
    let mut command = std::process::Command::new("ffmpeg");
    crate::commands::process_utils::hide_window(&mut command);
    if command
        .arg("-version")
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
    {
        return Some(std::path::PathBuf::from("ffmpeg"));
    }
    // 3. Common Windows install locations
    for candidate in &[
        "C:\\ffmpeg\\bin\\ffmpeg.exe",
        "C:\\Program Files\\ffmpeg\\bin\\ffmpeg.exe",
        "C:\\ProgramData\\chocolatey\\bin\\ffmpeg.exe",
        "C:\\tools\\ffmpeg\\bin\\ffmpeg.exe",
    ] {
        if std::path::Path::new(candidate).exists() {
            return Some(std::path::PathBuf::from(candidate));
        }
    }
    None
}

// ── FFmpeg auto-download (BtbN release discovery with Gyan fallback) ──────────

#[allow(dead_code)]
const FFMPEG_ZIP_URL: &str = "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip";
#[allow(dead_code)]
const FFMPEG_RELEASE_API: &str = "https://api.github.com/repos/BtbN/FFmpeg-Builds/releases/latest";

#[allow(dead_code)]
#[derive(Deserialize)]
struct GithubRelease {
    assets: Vec<GithubReleaseAsset>,
}

#[allow(dead_code)]
#[derive(Deserialize)]
struct GithubReleaseAsset {
    name: String,
    browser_download_url: String,
}

fn emit_ffmpeg(app: &AppHandle, msg: impl Into<String>) {
    let _ = app.emit(
        "editor:ffmpeg_status",
        serde_json::json!({ "msg": msg.into() }),
    );
}

#[allow(dead_code)]
async fn download_ffmpeg(app: &AppHandle) -> Result<(), String> {
    let dir = managed_ffmpeg_dir().ok_or("Cannot resolve home directory")?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("Cannot create ffmpeg dir: {e}"))?;

    let zip_path = dir.join("ffmpeg_download.zip");

    // ── Download ───────────────────────────────────────────────────────────────
    emit_ffmpeg(app, "Downloading FFmpeg (one-time, ~40 MB)…");

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(600))
        .user_agent("MoreAI-FFmpeg-Setup/1.0")
        .build()
        .map_err(|e| e.to_string())?;

    // GitHub redirects to CDN — follow redirects
    let ffmpeg_zip_url = resolve_ffmpeg_download_url(&client).await;
    let resp = client
        .get(&ffmpeg_zip_url)
        .send()
        .await
        .map_err(|e| format!("FFmpeg download failed: {e}"))?;

    if !resp.status().is_success() {
        return Err(format!(
            "FFmpeg download HTTP {} from {}",
            resp.status(),
            ffmpeg_zip_url
        ));
    }

    let total = resp.content_length().unwrap_or(0);
    let mut stream = resp.bytes_stream();
    let mut file = tokio::fs::File::create(&zip_path)
        .await
        .map_err(|e| format!("Cannot create zip file: {e}"))?;

    let mut done = 0u64;
    let mut last_pct = 0u32;
    use futures::StreamExt;
    use tokio::io::AsyncWriteExt;
    while let Some(chunk) = stream.next().await {
        let data = chunk.map_err(|e| format!("Download stream error: {e}"))?;
        file.write_all(&data)
            .await
            .map_err(|e| format!("Write error: {e}"))?;
        done += data.len() as u64;
        if total > 0 {
            let pct = (done * 100 / total) as u32;
            if pct >= last_pct + 5 {
                last_pct = pct;
                emit_ffmpeg(app, format!("Downloading FFmpeg… {pct}%"));
            }
        }
    }
    file.flush()
        .await
        .map_err(|e| format!("Flush error: {e}"))?;
    drop(file);

    // ── Extract ffmpeg.exe + ffprobe.exe from zip ──────────────────────────────
    emit_ffmpeg(app, "Extracting FFmpeg…");

    let zip_path_c = zip_path.clone();
    let dir_c = dir.clone();
    tokio::task::spawn_blocking(move || {
        let f = std::fs::File::open(&zip_path_c).map_err(|e| format!("Cannot open zip: {e}"))?;
        let mut archive = zip::ZipArchive::new(f).map_err(|e| format!("Zip open failed: {e}"))?;

        let mut extracted_ffmpeg = false;
        for i in 0..archive.len() {
            let mut entry = archive
                .by_index(i)
                .map_err(|e| format!("Zip entry error: {e}"))?;
            let raw_name = entry.name().to_string();
            // Match any path ending in /bin/ffmpeg.exe or /bin/ffprobe.exe
            let is_ffmpeg = raw_name.ends_with("/bin/ffmpeg.exe") || raw_name == "ffmpeg.exe";
            let is_ffprobe = raw_name.ends_with("/bin/ffprobe.exe") || raw_name == "ffprobe.exe";
            if !is_ffmpeg && !is_ffprobe {
                continue;
            }

            let filename = std::path::Path::new(&raw_name)
                .file_name()
                .ok_or("Bad zip entry name")?;
            let dest = dir_c.join(filename);
            let mut out = std::fs::File::create(&dest)
                .map_err(|e| format!("Cannot create {}: {e}", dest.display()))?;
            std::io::copy(&mut entry, &mut out).map_err(|e| format!("Extract error: {e}"))?;
            if is_ffmpeg {
                extracted_ffmpeg = true;
            }
        }
        if !extracted_ffmpeg {
            return Err("FFmpeg archive did not contain bin/ffmpeg.exe.".to_string());
        }
        Ok::<(), String>(())
    })
    .await
    .map_err(|e| format!("Spawn error: {e}"))??;

    // Cleanup zip
    let _ = std::fs::remove_file(&zip_path);

    emit_ffmpeg(app, "FFmpeg ready ✓");
    Ok(())
}

#[allow(dead_code)]
async fn resolve_ffmpeg_download_url(client: &reqwest::Client) -> String {
    let response = match client
        .get(FFMPEG_RELEASE_API)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
    {
        Ok(response) if response.status().is_success() => response,
        _ => return FFMPEG_ZIP_URL.to_string(),
    };

    let Ok(release) = response.json::<GithubRelease>().await else {
        return FFMPEG_ZIP_URL.to_string();
    };

    choose_ffmpeg_asset(&release.assets)
        .map(|asset| asset.browser_download_url.clone())
        .unwrap_or_else(|| FFMPEG_ZIP_URL.to_string())
}

#[allow(dead_code)]
fn choose_ffmpeg_asset(assets: &[GithubReleaseAsset]) -> Option<&GithubReleaseAsset> {
    assets
        .iter()
        .filter(|asset| {
            let name = asset.name.to_ascii_lowercase();
            name.ends_with(".zip")
                && name.contains("win64")
                && name.contains("gpl")
                && !name.contains("shared")
        })
        .max_by_key(|asset| {
            let name = asset.name.to_ascii_lowercase();
            let mut score = 0;
            if name.contains("master") {
                score += 4;
            }
            if name.contains("latest") {
                score += 2;
            }
            if name.ends_with("-gpl.zip") {
                score += 1;
            }
            score
        })
        .or_else(|| {
            assets.iter().find(|asset| {
                let name = asset.name.to_ascii_lowercase();
                name.ends_with(".zip") && name.contains("win64") && name.contains("gpl")
            })
        })
}

/// Ensure FFmpeg is available from the app bundle, managed path, PATH, or a known local install.
/// Returns the path to the ffmpeg executable.
#[tauri::command]
pub async fn ensure_ffmpeg_available(app: AppHandle) -> Result<String, String> {
    if let Some(p) = find_ffmpeg() {
        return Ok(p.to_string_lossy().to_string());
    }
    if let Some(p) = bundled_ffmpeg_exe(&app) {
        return Ok(p.to_string_lossy().to_string());
    }
    emit_ffmpeg(
        &app,
        "FFmpeg is missing. Release builds must bundle src-tauri/resources/ffmpeg.exe; dev builds can run scripts/build-release.ps1 or install FFmpeg on PATH.",
    );
    Err("FFmpeg is missing from bundled resources, managed install path, PATH, and known local install locations. Bundle src-tauri/resources/ffmpeg.exe before release.".to_string())
}

fn preset_params(preset: &str, edits: &serde_json::Value) -> (i64, i64, i64) {
    match preset {
        "youtube_hd" => (1920, 1080, 8000),
        "youtube_4k" => (3840, 2160, 35000),
        "tiktok" => (1080, 1920, 6000),
        "instagram_reel" => (1080, 1920, 6000),
        "linkedin" => (1920, 1080, 5000),
        "twitter_x" => (1280, 720, 5000),
        "custom" => {
            let w = edits["width"].as_i64().unwrap_or(1920);
            let h = edits["height"].as_i64().unwrap_or(1080);
            let b = edits["bitrate_kbps"].as_i64().unwrap_or(5000);
            (w, h, b)
        }
        _ => (1920, 1080, 8000),
    }
}

fn parse_ffmpeg_time_secs(time_str: &str) -> Option<f64> {
    // Parses "HH:MM:SS.FF" from FFmpeg progress line
    let parts: Vec<&str> = time_str.split(':').collect();
    if parts.len() != 3 {
        return None;
    }
    let h: f64 = parts[0].parse().ok()?;
    let m: f64 = parts[1].parse().ok()?;
    let s: f64 = parts[2].parse().ok()?;
    Some(h * 3600.0 + m * 60.0 + s)
}

async fn run_ffmpeg_with_progress(
    app: &AppHandle,
    ffmpeg: std::path::PathBuf,
    args: Vec<String>,
    total_s: i64,
) -> Result<(), String> {
    use tokio::io::AsyncBufReadExt;

    let mut command = tokio::process::Command::new(&ffmpeg);
    crate::commands::process_utils::hide_window_tokio(&mut command);
    let mut child = command
        .args(&args)
        .stderr(std::process::Stdio::piped())
        .spawn()
        .map_err(|e| format!("Failed to launch FFmpeg: {e}"))?;

    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| "FFmpeg stderr pipe was unavailable".to_string())?;
    let mut lines = tokio::io::BufReader::new(stderr).lines();
    let app_c = app.clone();
    let total_f = total_s as f64;

    let reader = tokio::spawn(async move {
        while let Ok(Some(line)) = lines.next_line().await {
            if let Some(idx) = line.find("time=") {
                let rest = &line[idx + 5..];
                let ts = rest.split_whitespace().next().unwrap_or("");
                if let Some(elapsed) = parse_ffmpeg_time_secs(ts) {
                    let pct = if total_f > 0.0 {
                        (elapsed / total_f * 100.0).min(99.0)
                    } else {
                        0.0
                    };
                    let _ = app_c.emit("editor:progress", serde_json::json!({ "percent": pct }));
                }
            }
        }
    });

    let status = child
        .wait()
        .await
        .map_err(|e| format!("FFmpeg wait error: {e}"))?;
    let _ = reader.await;

    if !status.success() {
        return Err(format!("FFmpeg exited with code {:?}", status.code()));
    }
    let _ = app.emit("editor:progress", serde_json::json!({ "percent": 100.0 }));
    Ok(())
}

fn build_ffmpeg_args(
    input_path: &str,
    edits: &serde_json::Value,
    duration_s: i64,
    output_path: &std::path::Path,
) -> Result<Vec<String>, String> {
    let mut args: Vec<String> = Vec::new();

    // Trim start — input-seek for speed (re-encoded anyway)
    let trim_start = edits["trim_start_s"].as_f64().unwrap_or(0.0);
    if trim_start > 0.0 {
        args.extend(["-ss".into(), format!("{trim_start:.3}")]);
    }

    args.extend(["-i".into(), input_path.to_string()]);

    // Trim end expressed as duration
    if let Some(trim_end) = edits["trim_end_s"].as_f64() {
        let dur = trim_end - trim_start;
        if dur > 0.0 {
            args.extend(["-t".into(), format!("{dur:.3}")]);
        }
    }

    // ── Video filter chain ─────────────────────────────────────────────────────
    let mut vf: Vec<String> = Vec::new();

    // Crop
    if let Some(c) = edits["crop"].as_object() {
        if let (Some(w), Some(h), Some(x), Some(y)) = (
            c.get("w").and_then(|v| v.as_i64()),
            c.get("h").and_then(|v| v.as_i64()),
            c.get("x").and_then(|v| v.as_i64()),
            c.get("y").and_then(|v| v.as_i64()),
        ) {
            vf.push(format!("crop={w}:{h}:{x}:{y}"));
        }
    }

    // Scale from export preset
    let preset = edits["export_preset"].as_str().unwrap_or("youtube_hd");
    let (target_w, target_h, bitrate_kbps) = preset_params(preset, edits);
    // scale with pad to keep aspect and letterbox/pillarbox as needed
    vf.push(format!(
        "scale={target_w}:{target_h}:force_original_aspect_ratio=decrease,pad={target_w}:{target_h}:(ow-iw)/2:(oh-ih)/2"
    ));

    // Color correction (AI Polish 12-D-5)
    if edits["apply_color_correction"].as_bool().unwrap_or(false) {
        vf.push("eq=contrast=1.05:saturation=1.1:brightness=0.01".into());
    }

    // Fade in / out (transitions from 12-C)
    let fade_in = edits["fade_in_s"].as_f64().unwrap_or(0.0);
    if fade_in > 0.0 {
        vf.push(format!("fade=t=in:st=0:d={fade_in:.2}"));
    }
    let fade_out = edits["fade_out_s"].as_f64().unwrap_or(0.0);
    if fade_out > 0.0 {
        let effective = edits["trim_end_s"]
            .as_f64()
            .map(|e| e - trim_start)
            .unwrap_or(duration_s as f64);
        let st = (effective - fade_out).max(0.0);
        vf.push(format!("fade=t=out:st={st:.2}:d={fade_out:.2}"));
    }

    // Text overlays (12-D-3)
    for ov in edits["text_overlays"].as_array().unwrap_or(&vec![]) {
        let text = ov["text"]
            .as_str()
            .unwrap_or("")
            .replace('\'', "\\'")
            .replace(':', "\\:");
        if text.is_empty() {
            continue;
        }
        let start = ov["start_s"].as_f64().unwrap_or(0.0);
        let end = ov["end_s"].as_f64().unwrap_or(3.0);
        let pos = ov["position"].as_str().unwrap_or("bottom");
        let y_expr = match pos {
            "top" => "80",
            "center" => "(h-text_h)/2",
            _ => "h-80",
        };
        vf.push(format!(
            "drawtext=text='{text}':fontsize=40:fontcolor=white:x=(w-text_w)/2:y={y_expr}:enable='between(t\\,{start:.2}\\,{end:.2})':box=1:boxcolor=black@0.5:boxborderw=8"
        ));
    }

    // Plugin video filters (12-F-4)
    for flt in edits["plugin_vf_filters"].as_array().unwrap_or(&vec![]) {
        if let Some(s) = flt.as_str() {
            if !s.is_empty() {
                vf.push(s.to_string());
            }
        }
    }

    if !vf.is_empty() {
        args.extend(["-vf".into(), vf.join(",")]);
    }

    // ── Audio filter chain ─────────────────────────────────────────────────────
    let mut af: Vec<String> = Vec::new();
    if edits["apply_loudnorm"].as_bool().unwrap_or(false) {
        af.push("loudnorm".into());
    }
    if !af.is_empty() {
        args.extend(["-af".into(), af.join(",")]);
    }

    // ── Output encoding ────────────────────────────────────────────────────────
    args.extend([
        "-c:v".into(),
        "libx264".into(),
        "-b:v".into(),
        format!("{bitrate_kbps}k"),
        "-c:a".into(),
        "aac".into(),
        "-movflags".into(),
        "+faststart".into(),
        "-y".into(),
        output_path.to_string_lossy().to_string(),
    ]);

    Ok(args)
}

#[allow(dead_code)]
fn exports_dir() -> std::path::PathBuf {
    let base = dirs::video_dir().unwrap_or_else(|| {
        std::path::PathBuf::from(
            std::env::var("USERPROFILE").unwrap_or_else(|_| "C:\\Users\\Public".into()),
        )
        .join("Videos")
    });
    base.join("MoreAI").join("exports")
}

// ── Tauri commands ────────────────────────────────────────────────────────────

/// Transcribe a recording using OpenAI Whisper API (if key available).
/// Falls back to actionable error if no key is configured.
#[tauri::command]
pub async fn transcribe_recording(
    state: State<'_, AppState>,
    recording_id: String,
) -> Result<(), String> {
    use sqlx::Row;

    // Get the recording file path
    let row = sqlx::query("SELECT file_path FROM p2p_recordings WHERE recording_id = ?")
        .bind(&recording_id)
        .fetch_one(&*state.pool)
        .await
        .map_err(|_| "Recording not found.".to_string())?;
    let file_path: String = row.get("file_path");

    // Try OpenAI Whisper API
    let api_key = crate::key_store::retrieve_key("direct_key_openai")
        .await
        .unwrap_or_default();
    if api_key.is_empty() {
        return Err("Transcription requires an OpenAI API key. Add your OpenAI key in Settings → Services to enable auto-captions.".to_string());
    }

    let audio_bytes = tokio::fs::read(&file_path)
        .await
        .map_err(|e| format!("Cannot read recording file: {e}"))?;

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(300))
        .build()
        .map_err(|e| e.to_string())?;

    // Use OpenAI Whisper API via multipart form
    let file_name = std::path::Path::new(&file_path)
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .to_string();
    let part = reqwest::multipart::Part::bytes(audio_bytes)
        .file_name(file_name)
        .mime_str("audio/mpeg")
        .map_err(|e| e.to_string())?;
    let form = reqwest::multipart::Form::new()
        .part("file", part)
        .text("model", "whisper-1")
        .text("response_format", "text");

    let resp = client
        .post("https://api.openai.com/v1/audio/transcriptions")
        .bearer_auth(&api_key)
        .multipart(form)
        .send()
        .await
        .map_err(|e| format!("Whisper API error: {e}"))?;

    if !resp.status().is_success() {
        let err = resp.text().await.unwrap_or_default();
        return Err(format!("Whisper API returned error: {err}"));
    }

    let transcript = resp.text().await.map_err(|e| e.to_string())?;
    let transcript = transcript.trim().to_string();

    if transcript.is_empty() {
        return Err("Transcription returned empty result.".to_string());
    }

    // Store transcript in the recording
    sqlx::query("UPDATE p2p_recordings SET transcript = ? WHERE recording_id = ?")
        .bind(&transcript)
        .bind(&recording_id)
        .execute(&*state.pool)
        .await
        .map_err(|e| e.to_string())?;

    Ok(())
}

/// AI Polish (12-D-5): FFmpeg loudnorm + subtle color correction.
#[tauri::command]
pub async fn analyze_recording(
    app: AppHandle,
    state: State<'_, AppState>,
    recording_id: String,
) -> Result<(), String> {
    use sqlx::Row;
    let row =
        sqlx::query("SELECT file_path, duration_s FROM p2p_recordings WHERE recording_id = ?")
            .bind(&recording_id)
            .fetch_one(&*state.pool)
            .await
            .map_err(|e| format!("Recording not found: {e}"))?;

    let input_path: String = row.get("file_path");
    let duration_s: i64 = row.get("duration_s");

    let ffmpeg = find_ffmpeg()
        .ok_or("FFmpeg not found. Install it (scoop install ffmpeg / winget install ffmpeg) and restart the app.")?;

    let input = std::path::PathBuf::from(&input_path);
    let stem = input
        .file_stem()
        .unwrap_or_default()
        .to_string_lossy()
        .to_string();
    let polished = input.with_file_name(format!("{stem}_polished.mp4"));

    let args = vec![
        "-i".into(),
        input_path,
        "-vf".into(),
        "eq=contrast=1.05:saturation=1.1:brightness=0.01".into(),
        "-af".into(),
        "loudnorm".into(),
        "-c:v".into(),
        "libx264".into(),
        "-c:a".into(),
        "aac".into(),
        "-y".into(),
        polished.to_string_lossy().to_string(),
    ];

    run_ffmpeg_with_progress(&app, ffmpeg, args, duration_s).await?;

    let _ = sqlx::query(
        "UPDATE p2p_recordings SET ai_analysis = 'polished', edited = 1 WHERE recording_id = ?",
    )
    .bind(&recording_id)
    .execute(&*state.pool)
    .await;

    Ok(())
}

/// Generate an instrumental music track via the music server (port 7861).
/// Wires to the existing ACE-Step music generation infrastructure.
#[tauri::command]
pub async fn generate_instrumental_track(
    _app: AppHandle,
    mood: String,
    tempo: i32,
    duration_s: Option<i32>,
) -> Result<String, String> {
    // Check if music server is alive
    let health_url = "http://127.0.0.1:7861/";
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(3))
        .build()
        .map_err(|e| e.to_string())?;

    if client.get(health_url).send().await.is_err() {
        return Err(
            "Music server is not running. Open the Music Studio tab to start it, then try again."
                .to_string(),
        );
    }

    // Generate instrumental via music server
    let duration = duration_s.unwrap_or(30);
    let prompt =
        format!("{mood} instrumental, {tempo} BPM, no vocals, background music, high quality");

    let gen_client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(7200))
        .build()
        .map_err(|e| e.to_string())?;

    let body = serde_json::json!({
        "inputs": prompt,
        "lyrics": "",
        "duration": duration,
        "infer_steps": 60,
        "guidance": 5.0,
        "candidates": 1,
        "mastering_preset": "stream",
    });

    let resp = gen_client
        .post("http://127.0.0.1:7861/generate")
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("Music server unreachable: {e}"))?;

    if !resp.status().is_success() {
        let err = resp.text().await.unwrap_or_default();
        return Err(format!("Music generation failed: {err}"));
    }

    #[derive(serde::Deserialize)]
    struct GenResp {
        mp3_path: Option<String>,
    }
    let gen: GenResp = resp.json().await.map_err(|e| e.to_string())?;
    gen.mp3_path
        .ok_or("Music server returned no file path.".to_string())
}

/// Full export with edits applied (12-A-1, 12-B-1, 12-C, 12-D).
#[tauri::command]
pub async fn apply_video_edits(
    app: AppHandle,
    state: State<'_, AppState>,
    recording_id: String,
    edits: serde_json::Value,
    save_path: String,
) -> Result<String, String> {
    use sqlx::Row;
    let row =
        sqlx::query("SELECT file_path, duration_s FROM p2p_recordings WHERE recording_id = ?")
            .bind(&recording_id)
            .fetch_one(&*state.pool)
            .await
            .map_err(|e| format!("Recording not found: {e}"))?;

    let input_path: String = row.get("file_path");
    let duration_s: i64 = row.get("duration_s");

    let ffmpeg = find_ffmpeg()
        .ok_or("FFmpeg not found. Open the Video Editor and wait for FFmpeg to download.")?;

    // Ensure parent directory exists
    let output_path = std::path::PathBuf::from(&save_path);
    if let Some(parent) = output_path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("Cannot create output dir: {e}"))?;
    }

    let args = build_ffmpeg_args(&input_path, &edits, duration_s, &output_path)?;

    run_ffmpeg_with_progress(&app, ffmpeg, args, duration_s).await?;

    let _ = sqlx::query("UPDATE p2p_recordings SET edited = 1 WHERE recording_id = ?")
        .bind(&recording_id)
        .execute(&*state.pool)
        .await;

    Ok(output_path.to_string_lossy().to_string())
}

/// "Create a Short" one-click (12-B-2): 9:16 crop + TikTok preset.
#[tauri::command]
pub async fn export_highlight_clip(
    app: AppHandle,
    state: State<'_, AppState>,
    recording_id: String,
    start_ms: i32,
    end_ms: i32,
    vertical_crop: bool,
    save_path: String,
) -> Result<String, String> {
    let mut edits = serde_json::json!({
        "export_preset": if vertical_crop { "tiktok" } else { "youtube_hd" },
        "apply_loudnorm": true,
        "apply_color_correction": false,
        "text_overlays": [],
        "plugin_vf_filters": [],
    });

    if start_ms > 0 || end_ms > 0 {
        edits["trim_start_s"] = serde_json::json!(start_ms as f64 / 1000.0);
        if end_ms > start_ms {
            edits["trim_end_s"] = serde_json::json!(end_ms as f64 / 1000.0);
        }
    }

    if vertical_crop {
        let crop_w = 608_i64;
        let crop_x = (1920 - crop_w) / 2;
        edits["crop"] = serde_json::json!({ "w": crop_w, "h": 1080, "x": crop_x, "y": 0 });
    }

    apply_video_edits(app, state, recording_id, edits, save_path).await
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
    // YouTube OAuth requires a Google Cloud project with YouTube Data API v3.
    // See address Stub issues.MD STUB-001 for setup instructions.
    Err("YouTube publishing requires Google OAuth credentials. Set up a Google Cloud project with YouTube Data API v3 access, then add your Client ID and Secret in Settings → Services.".to_string())
}

#[tauri::command]
pub async fn upload_to_youtube(
    _app: AppHandle,
    _file_path: String,
    _metadata: serde_json::Value,
) -> Result<(), String> {
    Err("YouTube upload requires Google OAuth setup. See Settings → Services to connect your YouTube account.".to_string())
}
