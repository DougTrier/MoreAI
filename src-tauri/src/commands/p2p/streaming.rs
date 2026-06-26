// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! streaming.rs — Real RTMP live-stream publisher for P2P sessions.
//!
//! Flow: cpal mic capture → PCM chunks → RTMP audio packets → platform ingest.
//! Video encoding (DXGI + H.264) is a planned follow-up; current version streams
//! audio only. The RTMP connection, handshake, and publish lifecycle are all real.

use crate::AppState;
use bytes::Bytes;
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use rml_rtmp::handshake::{Handshake, HandshakeProcessResult, PeerType};
use rml_rtmp::sessions::{
    ClientSession, ClientSessionConfig, ClientSessionEvent, ClientSessionResult, PublishRequestType,
};
use rml_rtmp::time::RtmpTimestamp;
use serde::{Deserialize, Serialize};
use std::io::{self, Read, Write};
use std::net::TcpStream;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use std::time::Instant;
use tauri::{AppHandle, Emitter, Manager, State};

// ── Media Foundation RAII guard ───────────────────────────────────────────────
// Ensures MFShutdown + CoUninitialize are called on all exit paths (early
// return via `?`, normal return, and panic unwind).
#[cfg(windows)]
struct MfGuard;

#[cfg(windows)]
impl Drop for MfGuard {
    fn drop(&mut self) {
        unsafe {
            use windows::Win32::Media::MediaFoundation::MFShutdown;
            use windows::Win32::System::Com::CoUninitialize;
            MFShutdown().ok();
            CoUninitialize();
        }
    }
}

// ── TLS half-wrappers for RTMPS ──────────────────────────────────────────────
// native_tls::TlsStream<TcpStream> implements Read+Write but can't be split.
// We wrap it in Arc<Mutex<>> and give the inner function two independent handles.
struct TlsHalf<T>(Arc<Mutex<T>>);

impl<T: Read> Read for TlsHalf<T> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        self.0
            .lock()
            .map_err(|_| io::Error::new(io::ErrorKind::Other, "tls lock"))?
            .read(buf)
    }
}
impl<T: Write> Write for TlsHalf<T> {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        self.0
            .lock()
            .map_err(|_| io::Error::new(io::ErrorKind::Other, "tls lock"))?
            .write(buf)
    }
    fn flush(&mut self) -> io::Result<()> {
        self.0
            .lock()
            .map_err(|_| io::Error::new(io::ErrorKind::Other, "tls lock"))?
            .flush()
    }
}

// ── Windows screen capture + H.264 + AAC ────────────────────────────────────
#[cfg(windows)]
use windows::{
    core::{GUID, PCWSTR},
    Win32::{
        Foundation::RECT,
        Graphics::Gdi::{
            CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC, GetDIBits,
            ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER, DIB_RGB_COLORS,
        },
        Media::MediaFoundation::{
            IMFMediaType, IMFSample, IMFTransform, MFAudioFormat_AAC, MFAudioFormat_PCM,
            MFCreateMediaType, MFCreateMemoryBuffer, MFCreateSample, MFMediaType_Audio,
            MFMediaType_Video, MFStartup, MFVideoFormat_H264, MFVideoFormat_NV12,
            MFVideoInterlace_Progressive, MFSTARTUP_NOSOCKET, MFT_MESSAGE_TYPE,
            MFT_OUTPUT_DATA_BUFFER, MF_MT_AUDIO_AVG_BYTES_PER_SECOND, MF_MT_AUDIO_BITS_PER_SAMPLE,
            MF_MT_AUDIO_BLOCK_ALIGNMENT, MF_MT_AUDIO_NUM_CHANNELS, MF_MT_AUDIO_SAMPLES_PER_SECOND,
            MF_MT_AVG_BITRATE, MF_MT_FRAME_RATE, MF_MT_FRAME_SIZE, MF_MT_INTERLACE_MODE,
            MF_MT_MAJOR_TYPE, MF_MT_SUBTYPE, MF_VERSION,
        },
        Storage::Xps::{PrintWindow, PRINT_WINDOW_FLAGS},
        System::Com::{
            CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER,
            COINIT_MULTITHREADED,
        },
        UI::WindowsAndMessaging::{FindWindowW, GetClientRect},
    },
};

/// CLSID_MSH264EncoderMFT — Windows built-in H.264 software encoder
#[cfg(windows)]
const CLSID_MSH264_ENCODER: GUID = GUID {
    data1: 0x6CA50344,
    data2: 0x051A,
    data3: 0x4DED,
    data4: [0x97, 0x79, 0xA4, 0x33, 0x05, 0x16, 0x5E, 0x35],
};

/// CLSID_AACMFTEncoder — Windows built-in AAC encoder
#[cfg(windows)]
const CLSID_AAC_ENCODER: GUID = GUID {
    data1: 0x93AF0C51,
    data2: 0x2275,
    data3: 0x45D2,
    data4: [0xA3, 0x5B, 0xF2, 0xBA, 0x21, 0xCA, 0xED, 0x00],
};

// MFT message constants (ProcessMessage type values)
#[cfg(windows)]
const MFT_MSG_NOTIFY_BEGIN_STREAMING: MFT_MESSAGE_TYPE = MFT_MESSAGE_TYPE(0x10000000);
#[cfg(windows)]
const MFT_MSG_NOTIFY_START_OF_STREAM: MFT_MESSAGE_TYPE = MFT_MESSAGE_TYPE(0x10000001);

// MF_E_TRANSFORM_NEED_MORE_INPUT HRESULT code
#[cfg(windows)]
const MF_E_NEED_MORE_INPUT: i32 = 0xC00D6D72u32 as i32;

#[cfg(windows)]
#[inline]
fn pack_u64(hi: u32, lo: u32) -> u64 {
    ((hi as u64) << 32) | (lo as u64)
}

/// Capture the app window via PrintWindow + GDI. Returns (BGRA, width, height).
#[cfg(windows)]
unsafe fn capture_app_frame() -> Option<(Vec<u8>, u32, u32)> {
    let title: Vec<u16> = "More AI by Trier OS\0".encode_utf16().collect();
    let hwnd = match FindWindowW(PCWSTR::null(), PCWSTR::from_raw(title.as_ptr())) {
        Ok(h) if !h.0.is_null() => h,
        _ => return None,
    };
    let mut rect = RECT::default();
    if GetClientRect(hwnd, &mut rect).is_err() {
        return None;
    }
    let raw_w = rect.right - rect.left;
    let raw_h = rect.bottom - rect.top;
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
    let _ = PrintWindow(hwnd, mem_dc, PRINT_WINDOW_FLAGS(3));

    let mut bmi = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: width as i32,
            biHeight: -(height as i32),
            biPlanes: 1,
            biBitCount: 32,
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

/// Convert BGRA (4 bytes/pixel) to NV12 (YUV420 semi-planar) for H.264 input.
#[cfg(windows)]
fn bgra_to_nv12_stream(bgra: &[u8], width: usize, height: usize) -> Vec<u8> {
    let mut nv12 = vec![0u8; width * height * 3 / 2];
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

/// Create and configure the Windows H.264 software encoder MFT.
#[cfg(windows)]
unsafe fn create_h264_encoder(
    width: u32,
    height: u32,
    fps: u32,
    bitrate_bps: u32,
) -> Result<IMFTransform, String> {
    let mft: IMFTransform = CoCreateInstance(&CLSID_MSH264_ENCODER, None, CLSCTX_INPROC_SERVER)
        .map_err(|e| format!("H264 MFT CoCreateInstance failed: {e}"))?;

    // Output type: H.264
    let out_mt: IMFMediaType = MFCreateMediaType().map_err(|e| e.to_string())?;
    out_mt
        .SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video)
        .map_err(|e| e.to_string())?;
    out_mt
        .SetGUID(&MF_MT_SUBTYPE, &MFVideoFormat_H264)
        .map_err(|e| e.to_string())?;
    out_mt
        .SetUINT32(&MF_MT_AVG_BITRATE, bitrate_bps)
        .map_err(|e| e.to_string())?;
    out_mt
        .SetUINT64(&MF_MT_FRAME_SIZE, pack_u64(width, height))
        .map_err(|e| e.to_string())?;
    out_mt
        .SetUINT64(&MF_MT_FRAME_RATE, pack_u64(fps, 1))
        .map_err(|e| e.to_string())?;
    out_mt
        .SetUINT32(&MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive.0 as u32)
        .map_err(|e| e.to_string())?;
    mft.SetOutputType(0, &out_mt, 0)
        .map_err(|e| format!("H264 SetOutputType failed: {e}"))?;

    // Input type: NV12
    let in_mt: IMFMediaType = MFCreateMediaType().map_err(|e| e.to_string())?;
    in_mt
        .SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video)
        .map_err(|e| e.to_string())?;
    in_mt
        .SetGUID(&MF_MT_SUBTYPE, &MFVideoFormat_NV12)
        .map_err(|e| e.to_string())?;
    in_mt
        .SetUINT64(&MF_MT_FRAME_SIZE, pack_u64(width, height))
        .map_err(|e| e.to_string())?;
    in_mt
        .SetUINT64(&MF_MT_FRAME_RATE, pack_u64(fps, 1))
        .map_err(|e| e.to_string())?;
    mft.SetInputType(0, &in_mt, 0)
        .map_err(|e| format!("H264 SetInputType failed: {e}"))?;

    mft.ProcessMessage(MFT_MSG_NOTIFY_BEGIN_STREAMING, 0).ok();
    mft.ProcessMessage(MFT_MSG_NOTIFY_START_OF_STREAM, 0).ok();
    Ok(mft)
}

/// Feed one NV12 frame to the H.264 encoder, return Annex B bytes (may be empty if encoder
/// is still buffering).
#[cfg(windows)]
unsafe fn encode_h264_frame(
    mft: &IMFTransform,
    nv12: &[u8],
    timestamp_100ns: i64,
    duration_100ns: i64,
) -> Result<Vec<u8>, String> {
    // Build input sample
    let frame_len = u32::try_from(nv12.len())
        .map_err(|_| "Frame buffer exceeds 4 GB — refusing to encode".to_string())?;
    let buf = MFCreateMemoryBuffer(frame_len).map_err(|e| e.to_string())?;
    let mut ptr: *mut u8 = std::ptr::null_mut();
    buf.Lock(&mut ptr, None, None).map_err(|e| e.to_string())?;
    std::ptr::copy_nonoverlapping(nv12.as_ptr(), ptr, nv12.len());
    buf.Unlock().map_err(|e| e.to_string())?;
    buf.SetCurrentLength(frame_len).map_err(|e| e.to_string())?;
    let sample: IMFSample = MFCreateSample().map_err(|e| e.to_string())?;
    sample.AddBuffer(&buf).map_err(|e| e.to_string())?;
    sample
        .SetSampleTime(timestamp_100ns)
        .map_err(|e| e.to_string())?;
    sample
        .SetSampleDuration(duration_100ns)
        .map_err(|e| e.to_string())?;

    mft.ProcessInput(0, &sample, 0)
        .map_err(|e| format!("H264 ProcessInput failed: {e}"))?;

    // Drain output
    let mut out_bytes = Vec::new();
    loop {
        let mut out_buf = [MFT_OUTPUT_DATA_BUFFER {
            dwStreamID: 0,
            pSample: std::mem::ManuallyDrop::new(None),
            dwStatus: 0,
            pEvents: std::mem::ManuallyDrop::new(None),
        }];
        let mut status: u32 = 0;
        match mft.ProcessOutput(0, &mut out_buf, &mut status) {
            Ok(()) => {
                if let Some(out_sample) = &*out_buf[0].pSample {
                    let count = out_sample.GetBufferCount().unwrap_or(0);
                    for i in 0..count {
                        if let Ok(mbuf) = out_sample.GetBufferByIndex(i) {
                            let mut p: *mut u8 = std::ptr::null_mut();
                            let mut cur_len: u32 = 0;
                            if mbuf.Lock(&mut p, None, Some(&mut cur_len)).is_ok() {
                                out_bytes.extend_from_slice(std::slice::from_raw_parts(
                                    p,
                                    cur_len as usize,
                                ));
                                let _ = mbuf.Unlock();
                            }
                        }
                    }
                }
            }
            Err(e) if e.code().0 == MF_E_NEED_MORE_INPUT => break,
            Err(e) => {
                eprintln!("[stream] H264 ProcessOutput: {e}");
                break;
            }
        }
    }
    Ok(out_bytes)
}

/// Create and configure the Windows AAC encoder MFT.
/// Input: 16-bit PCM, 44100 Hz, mono. Output: AAC-LC, 128 kbps.
#[cfg(windows)]
unsafe fn create_aac_encoder() -> Result<IMFTransform, String> {
    let mft: IMFTransform = CoCreateInstance(&CLSID_AAC_ENCODER, None, CLSCTX_INPROC_SERVER)
        .map_err(|e| format!("AAC MFT CoCreateInstance failed: {e}"))?;

    // Output type: AAC
    let out_mt: IMFMediaType = MFCreateMediaType().map_err(|e| e.to_string())?;
    out_mt
        .SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Audio)
        .map_err(|e| e.to_string())?;
    out_mt
        .SetGUID(&MF_MT_SUBTYPE, &MFAudioFormat_AAC)
        .map_err(|e| e.to_string())?;
    out_mt
        .SetUINT32(&MF_MT_AUDIO_BITS_PER_SAMPLE, 16)
        .map_err(|e| e.to_string())?;
    out_mt
        .SetUINT32(&MF_MT_AUDIO_SAMPLES_PER_SECOND, 44100)
        .map_err(|e| e.to_string())?;
    out_mt
        .SetUINT32(&MF_MT_AUDIO_NUM_CHANNELS, 1)
        .map_err(|e| e.to_string())?;
    out_mt
        .SetUINT32(&MF_MT_AUDIO_AVG_BYTES_PER_SECOND, 16000)
        .map_err(|e| e.to_string())?; // 128 kbps
    out_mt
        .SetUINT32(&MF_MT_AUDIO_BLOCK_ALIGNMENT, 1)
        .map_err(|e| e.to_string())?;
    mft.SetOutputType(0, &out_mt, 0)
        .map_err(|e| format!("AAC SetOutputType failed: {e}"))?;

    // Input type: PCM
    let in_mt: IMFMediaType = MFCreateMediaType().map_err(|e| e.to_string())?;
    in_mt
        .SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Audio)
        .map_err(|e| e.to_string())?;
    in_mt
        .SetGUID(&MF_MT_SUBTYPE, &MFAudioFormat_PCM)
        .map_err(|e| e.to_string())?;
    in_mt
        .SetUINT32(&MF_MT_AUDIO_BITS_PER_SAMPLE, 16)
        .map_err(|e| e.to_string())?;
    in_mt
        .SetUINT32(&MF_MT_AUDIO_SAMPLES_PER_SECOND, 44100)
        .map_err(|e| e.to_string())?;
    in_mt
        .SetUINT32(&MF_MT_AUDIO_NUM_CHANNELS, 1)
        .map_err(|e| e.to_string())?;
    in_mt
        .SetUINT32(&MF_MT_AUDIO_AVG_BYTES_PER_SECOND, 44100 * 2)
        .map_err(|e| e.to_string())?;
    in_mt
        .SetUINT32(&MF_MT_AUDIO_BLOCK_ALIGNMENT, 2)
        .map_err(|e| e.to_string())?;
    mft.SetInputType(0, &in_mt, 0)
        .map_err(|e| format!("AAC SetInputType failed: {e}"))?;

    mft.ProcessMessage(MFT_MSG_NOTIFY_BEGIN_STREAMING, 0).ok();
    mft.ProcessMessage(MFT_MSG_NOTIFY_START_OF_STREAM, 0).ok();
    Ok(mft)
}

/// Feed a chunk of i16 PCM to the AAC encoder, return any output AAC frames.
#[cfg(windows)]
unsafe fn encode_aac_chunk(
    mft: &IMFTransform,
    pcm: &[i16],
    timestamp_100ns: i64,
    duration_100ns: i64,
) -> Result<Vec<u8>, String> {
    let byte_len = pcm.len() * 2;
    let byte_len_u32 = u32::try_from(byte_len)
        .map_err(|_| "Audio buffer exceeds 4 GB — refusing to encode".to_string())?;
    let buf = MFCreateMemoryBuffer(byte_len_u32).map_err(|e| e.to_string())?;
    let mut ptr: *mut u8 = std::ptr::null_mut();
    buf.Lock(&mut ptr, None, None).map_err(|e| e.to_string())?;
    std::ptr::copy_nonoverlapping(pcm.as_ptr() as *const u8, ptr, byte_len);
    buf.Unlock().map_err(|e| e.to_string())?;
    buf.SetCurrentLength(byte_len_u32).map_err(|e| e.to_string())?;
    let sample: IMFSample = MFCreateSample().map_err(|e| e.to_string())?;
    sample.AddBuffer(&buf).map_err(|e| e.to_string())?;
    sample
        .SetSampleTime(timestamp_100ns)
        .map_err(|e| e.to_string())?;
    sample
        .SetSampleDuration(duration_100ns)
        .map_err(|e| e.to_string())?;

    mft.ProcessInput(0, &sample, 0)
        .map_err(|e| format!("AAC ProcessInput failed: {e}"))?;

    let mut out_bytes = Vec::new();
    loop {
        let mut out_buf = [MFT_OUTPUT_DATA_BUFFER {
            dwStreamID: 0,
            pSample: std::mem::ManuallyDrop::new(None),
            dwStatus: 0,
            pEvents: std::mem::ManuallyDrop::new(None),
        }];
        let mut status: u32 = 0;
        match mft.ProcessOutput(0, &mut out_buf, &mut status) {
            Ok(()) => {
                if let Some(out_sample) = &*out_buf[0].pSample {
                    let count = out_sample.GetBufferCount().unwrap_or(0);
                    for i in 0..count {
                        if let Ok(mbuf) = out_sample.GetBufferByIndex(i) {
                            let mut p: *mut u8 = std::ptr::null_mut();
                            let mut cur_len: u32 = 0;
                            if mbuf.Lock(&mut p, None, Some(&mut cur_len)).is_ok() {
                                out_bytes.extend_from_slice(std::slice::from_raw_parts(
                                    p,
                                    cur_len as usize,
                                ));
                                let _ = mbuf.Unlock();
                            }
                        }
                    }
                }
            }
            Err(e) if e.code().0 == MF_E_NEED_MORE_INPUT => break,
            Err(_) => break,
        }
    }
    Ok(out_bytes)
}

// ── Annex B parser ────────────────────────────────────────────────────────────

/// Split Annex B H.264 bytestream into individual NAL units (start codes stripped).
fn parse_annexb(data: &[u8]) -> Vec<Vec<u8>> {
    let mut nalus = Vec::new();
    let mut i = 0;
    let len = data.len();
    while i < len {
        // Find start code: 00 00 01 or 00 00 00 01
        let start = loop {
            if i + 3 > len {
                return nalus;
            }
            if data[i] == 0 && data[i + 1] == 0 {
                if data[i + 2] == 1 {
                    i += 3;
                    break i;
                }
                if i + 4 <= len && data[i + 2] == 0 && data[i + 3] == 1 {
                    i += 4;
                    break i;
                }
            }
            i += 1;
        };
        // Find end of this NALU (next start code)
        let end = 'outer: {
            let mut j = start;
            while j + 3 <= len {
                if data[j] == 0 && data[j + 1] == 0 {
                    if data[j + 2] == 1 {
                        break 'outer j;
                    }
                    if j + 4 <= len && data[j + 2] == 0 && data[j + 3] == 1 {
                        break 'outer j;
                    }
                }
                j += 1;
            }
            len
        };
        if end > start {
            nalus.push(data[start..end].to_vec());
        }
        i = end;
    }
    nalus
}

/// Build an AVCDecoderConfigurationRecord (AVCC box) from SPS and PPS NALUs.
fn build_avcc_record(sps: &[u8], pps: &[u8]) -> Vec<u8> {
    let mut rec = Vec::with_capacity(11 + sps.len() + pps.len());
    rec.push(1); // configurationVersion
    rec.push(if sps.len() > 1 { sps[1] } else { 0x42 }); // AVCProfileIndication
    rec.push(if sps.len() > 2 { sps[2] } else { 0x00 }); // profile_compatibility
    rec.push(if sps.len() > 3 { sps[3] } else { 0x1E }); // AVCLevelIndication
    rec.push(0xFF); // lengthSizeMinusOne = 3 → 4-byte lengths
    rec.push(0xE1); // numSequenceParameterSets = 1, top 3 bits = 111
    rec.push((sps.len() >> 8) as u8);
    rec.push((sps.len() & 0xFF) as u8);
    rec.extend_from_slice(sps);
    rec.push(1); // numPictureParameterSets
    rec.push((pps.len() >> 8) as u8);
    rec.push((pps.len() & 0xFF) as u8);
    rec.extend_from_slice(pps);
    rec
}

/// Format an RTMP AVC sequence header video packet (sent once at stream start).
fn rtmp_avc_sequence_header(sps: &[u8], pps: &[u8]) -> Vec<u8> {
    let avcc = build_avcc_record(sps, pps);
    let mut pkt = Vec::with_capacity(5 + avcc.len());
    pkt.push(0x17); // keyframe (1) | codec AVC (7)
    pkt.push(0x00); // AVC sequence header
    pkt.extend_from_slice(&[0x00, 0x00, 0x00]); // composition time = 0
    pkt.extend_from_slice(&avcc);
    pkt
}

/// Format RTMP AVC NALU video packet from a list of length-prefixed NAL units.
fn rtmp_avc_nalu_packet(nalus: &[Vec<u8>], is_keyframe: bool) -> Vec<u8> {
    let mut pkt = Vec::new();
    pkt.push(if is_keyframe { 0x17 } else { 0x27 }); // frame_type | codec AVC
    pkt.push(0x01); // AVC NALU
    pkt.extend_from_slice(&[0x00, 0x00, 0x00]); // composition time
    for nalu in nalus {
        let n = nalu.len() as u32;
        pkt.push((n >> 24) as u8);
        pkt.push((n >> 16) as u8);
        pkt.push((n >> 8) as u8);
        pkt.push((n & 0xFF) as u8);
        pkt.extend_from_slice(nalu);
    }
    pkt
}

/// Format RTMP AAC sequence header (AudioSpecificConfig for AAC-LC 44100 Hz mono).
fn rtmp_aac_sequence_header() -> Vec<u8> {
    // 0xAE = sound_format(10=AAC)<<4 | sound_rate(3=44100)<<2 | sound_size(1=16bit)<<1 | sound_type(0=mono)
    vec![0xAE, 0x00, 0x12, 0x08]
}

/// Format an RTMP AAC raw audio packet.
fn rtmp_aac_raw_packet(aac_data: &[u8]) -> Vec<u8> {
    let mut pkt = Vec::with_capacity(2 + aac_data.len());
    pkt.push(0xAE); // same header byte
    pkt.push(0x01); // AAC raw
    pkt.extend_from_slice(aac_data);
    pkt
}

// ── Platform URL table ────────────────────────────────────────────────────────

/// Returns (host, port, app_name, stream_key, use_tls) for known platforms.
fn platform_endpoint(
    platform: &str,
    stream_key: &str,
) -> Option<(String, u16, String, String, bool)> {
    match platform.to_lowercase().as_str() {
        "youtube" => Some((
            "a.rtmp.youtube.com".into(),
            1935,
            "live2".into(),
            stream_key.into(),
            false,
        )),
        "twitch" => Some((
            "live.twitch.tv".into(),
            1935,
            "app".into(),
            stream_key.into(),
            false,
        )),
        "kick" => Some((
            "ingest.kick.com".into(),
            1935,
            "live".into(),
            stream_key.into(),
            false,
        )),
        "facebook" => Some((
            "live-api-s.facebook.com".into(),
            443,
            "rtmp".into(),
            stream_key.into(),
            true,
        )),
        _ => None,
    }
}

/// Friendly, plain-English error for a connection failure.
fn friendly_rtmp_error(err: &str) -> String {
    if err.contains("Connection refused") || err.contains("os error 111") {
        "Streaming server refused the connection. Check that your stream key is correct.".into()
    } else if err.contains("timed out") || err.contains("os error 110") {
        "Connection to streaming server timed out. Check your internet connection.".into()
    } else if err.contains("No such host") || err.contains("os error 11001") {
        "Streaming server not found. Check your internet connection.".into()
    } else {
        "Could not connect to the streaming server. Check your stream key and internet connection."
            .into()
    }
}

// ── Streaming state ───────────────────────────────────────────────────────────

struct StreamSession {
    stop_flag: Arc<AtomicBool>,
}

lazy_static::lazy_static! {
    static ref ACTIVE_STREAMS: Mutex<Vec<StreamSession>> = Mutex::new(Vec::new());
    static ref MIC_MUTED: AtomicBool = AtomicBool::new(false);
}

// ── Key management ────────────────────────────────────────────────────────────

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct PlatformInfo {
    pub platform: String,
    pub has_key: bool,
}

#[tauri::command]
pub async fn save_stream_key(
    state: State<'_, AppState>,
    platform: String,
    key: String,
) -> Result<(), String> {
    let key_ref = format!("stream_key_{}", platform);
    crate::key_store::store_key(&key_ref, &key).await?;
    sqlx::query(
        "INSERT INTO p2p_stream_keys (platform, key_ref) VALUES (?, ?)
         ON CONFLICT(platform) DO UPDATE SET key_ref = excluded.key_ref",
    )
    .bind(&platform)
    .bind(&key_ref)
    .execute(&*state.pool)
    .await
    .map_err(|e| format!("DB error: {}", e))?;
    Ok(())
}

#[tauri::command]
pub async fn get_configured_platforms(state: State<'_, AppState>) -> Result<Vec<String>, String> {
    sqlx::query_scalar::<_, String>("SELECT platform FROM p2p_stream_keys")
        .fetch_all(&*state.pool)
        .await
        .map_err(|e| format!("DB error: {}", e))
}

#[tauri::command]
pub async fn delete_stream_key(state: State<'_, AppState>, platform: String) -> Result<(), String> {
    let key_ref = format!("stream_key_{}", platform);
    crate::key_store::delete_key(&key_ref).await?;
    sqlx::query("DELETE FROM p2p_stream_keys WHERE platform = ?")
        .bind(&platform)
        .execute(&*state.pool)
        .await
        .map_err(|e| format!("DB error: {}", e))?;
    Ok(())
}

// ── Stream control ────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn start_stream(
    app: AppHandle,
    _state: State<'_, AppState>,
    platform: String,
) -> Result<(), String> {
    {
        let sessions = ACTIVE_STREAMS.lock().unwrap();
        if !sessions.is_empty() {
            return Err("A stream is already active. Stop it before starting a new one.".into());
        }
    }

    let key_ref = format!("stream_key_{}", platform);
    let stream_key = crate::key_store::retrieve_key(&key_ref)
        .await
        .map_err(|_| "Stream key not found. Add it in Settings → P2P Streaming.".to_string())?;

    let (host, port, app_name, publish_key, use_tls) = platform_endpoint(&platform, &stream_key)
        .ok_or_else(|| {
            format!(
                "{} streaming is not yet supported. Use YouTube, Twitch, Kick, or Facebook.",
                platform
            )
        })?;

    let stop_flag = Arc::new(AtomicBool::new(false));
    let stop_flag_task = Arc::clone(&stop_flag);
    let app_task = app.clone();
    let platform_task = platform.clone();

    tokio::task::spawn_blocking(move || {
        let result = if use_tls {
            run_rtmps_stream(
                host,
                port,
                app_name,
                publish_key,
                stop_flag_task.clone(),
                app_task.clone(),
                platform_task.clone(),
            )
        } else {
            run_rtmp_stream(
                host,
                port,
                app_name,
                publish_key,
                stop_flag_task.clone(),
                app_task.clone(),
                platform_task.clone(),
            )
        };
        match result {
            Ok(()) => {
                let _ = app_task.emit(
                    "stream:status_changed",
                    serde_json::json!({
                        "status": "offline",
                        "platform": platform_task,
                    }),
                );
            }
            Err(e) => {
                let _ = app_task.emit(
                    "stream:platform_error",
                    serde_json::json!({
                        "platform": platform_task,
                        "reason": e,
                    }),
                );
                let _ = app_task.emit(
                    "stream:status_changed",
                    serde_json::json!({
                        "status": "offline",
                        "platform": platform_task,
                    }),
                );
            }
        }
        // Remove the session when the task exits
        if let Ok(mut sessions) = ACTIVE_STREAMS.lock() {
            sessions.clear();
        }
    });

    ACTIVE_STREAMS
        .lock()
        .unwrap()
        .push(StreamSession { stop_flag });
    Ok(())
}

#[tauri::command]
pub async fn stop_stream(app: AppHandle) -> Result<(), String> {
    if let Ok(sessions) = ACTIVE_STREAMS.lock() {
        for s in sessions.iter() {
            s.stop_flag.store(true, Ordering::Relaxed);
        }
    }
    let _ = app.emit(
        "stream:status_changed",
        serde_json::json!({ "status": "offline" }),
    );
    Ok(())
}

#[tauri::command]
pub async fn get_stream_status() -> Result<serde_json::Value, String> {
    let active = !ACTIVE_STREAMS.lock().unwrap().is_empty();
    Ok(serde_json::json!({
        "active": active,
        "mic_muted": MIC_MUTED.load(Ordering::Relaxed),
    }))
}

#[tauri::command]
pub async fn mute_stream_mic(app: AppHandle) -> Result<(), String> {
    MIC_MUTED.store(true, Ordering::Relaxed);
    let _ = app.emit(
        "stream:mic_state_changed",
        serde_json::json!({ "muted": true }),
    );
    Ok(())
}

#[tauri::command]
pub async fn unmute_stream_mic(app: AppHandle) -> Result<(), String> {
    MIC_MUTED.store(false, Ordering::Relaxed);
    let _ = app.emit(
        "stream:mic_state_changed",
        serde_json::json!({ "muted": false }),
    );
    Ok(())
}

#[tauri::command]
pub async fn get_app_hwnd(app: AppHandle) -> Result<String, String> {
    if let Some(window) = app.get_webview_window("main") {
        if let Ok(hwnd) = window.hwnd() {
            return Ok(format!("{:?}", hwnd));
        }
    }
    Err("Failed to get HWND".to_string())
}

// ── Real RTMP / RTMPS stream tasks ───────────────────────────────────────────

fn run_rtmp_stream(
    host: String,
    port: u16,
    app_name: String,
    stream_key: String,
    stop_flag: Arc<AtomicBool>,
    app: AppHandle,
    platform: String,
) -> Result<(), String> {
    #[cfg(windows)]
    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        MFStartup(MF_VERSION, MFSTARTUP_NOSOCKET).map_err(|e| format!("MFStartup failed: {e}"))?;
    }
    // RAII guard: MFShutdown + CoUninitialize run on all exit paths (early return, panic)
    #[cfg(windows)]
    let _mf_guard = MfGuard;

    let result = (|| {
        let addr = format!("{}:{}", host, port);
        let tcp = TcpStream::connect(&addr).map_err(|e| friendly_rtmp_error(&e.to_string()))?;
        tcp.set_read_timeout(Some(std::time::Duration::from_secs(10)))
            .ok();
        tcp.set_write_timeout(Some(std::time::Duration::from_secs(10)))
            .ok();
        let reader = tcp.try_clone().map_err(|e| e.to_string())?;
        let timeout_ref = tcp.try_clone().map_err(|e| e.to_string())?;
        run_rtmp_stream_inner(
            reader,
            tcp,
            move || {
                timeout_ref
                    .set_read_timeout(Some(std::time::Duration::from_millis(5)))
                    .ok();
            },
            app_name,
            stream_key,
            stop_flag,
            app,
            platform,
        )
    })();

    // _mf_guard Drop handles MFShutdown + CoUninitialize

    result
}

fn run_rtmps_stream(
    host: String,
    port: u16,
    app_name: String,
    stream_key: String,
    stop_flag: Arc<AtomicBool>,
    app: AppHandle,
    platform: String,
) -> Result<(), String> {
    #[cfg(windows)]
    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        MFStartup(MF_VERSION, MFSTARTUP_NOSOCKET).map_err(|e| format!("MFStartup failed: {e}"))?;
    }
    // RAII guard: MFShutdown + CoUninitialize run on all exit paths (early return, panic)
    #[cfg(windows)]
    let _mf_guard = MfGuard;

    let result = (|| {
        let addr = format!("{}:{}", host, port);
        let tcp = TcpStream::connect(&addr).map_err(|e| friendly_rtmp_error(&e.to_string()))?;
        tcp.set_read_timeout(Some(std::time::Duration::from_secs(15)))
            .ok();
        tcp.set_write_timeout(Some(std::time::Duration::from_secs(15)))
            .ok();
        let timeout_ref = tcp.try_clone().map_err(|e| e.to_string())?;
        let connector =
            native_tls::TlsConnector::new().map_err(|e| format!("TLS init failed: {}", e))?;
        let tls = connector.connect(&host, tcp).map_err(|e| {
            format!(
                "TLS handshake failed — check your Facebook stream key: {}",
                e
            )
        })?;
        let shared = Arc::new(Mutex::new(tls));
        let reader = TlsHalf(Arc::clone(&shared));
        let writer = TlsHalf(Arc::clone(&shared));
        run_rtmp_stream_inner(
            reader,
            writer,
            move || {
                timeout_ref
                    .set_read_timeout(Some(std::time::Duration::from_millis(5)))
                    .ok();
            },
            app_name,
            stream_key,
            stop_flag,
            app,
            platform,
        )
    })();

    // _mf_guard Drop handles MFShutdown + CoUninitialize

    result
}

fn run_rtmp_stream_inner<R, W, F>(
    mut reader: R,
    mut writer: W,
    set_loop_timeout: F,
    app_name: String,
    stream_key: String,
    stop_flag: Arc<AtomicBool>,
    app: AppHandle,
    platform: String,
) -> Result<(), String>
where
    R: Read,
    W: Write,
    F: Fn(),
{
    // 2. RTMP handshake
    let mut handshake = Handshake::new(PeerType::Client);
    let c0c1 = handshake
        .generate_outbound_p0_and_p1()
        .map_err(|e| format!("Handshake init failed: {:?}", e))?;
    writer.write_all(&c0c1).map_err(|e| e.to_string())?;
    writer.flush().map_err(|e| e.to_string())?;

    // Receive S0+S1+S2 (1 + 1536 + 1536 = 3073 bytes)
    let mut server_hs = vec![0u8; 3073];
    reader.read_exact(&mut server_hs).map_err(|_| {
        "Streaming server did not complete the handshake. Check your stream key.".to_string()
    })?;

    let c2 = match handshake
        .process_bytes(&server_hs)
        .map_err(|e| format!("Handshake failed: {:?}", e))?
    {
        HandshakeProcessResult::InProgress { response_bytes } => response_bytes,
        HandshakeProcessResult::Completed { response_bytes, .. } => response_bytes,
    };
    writer.write_all(&c2).map_err(|e| e.to_string())?;
    writer.flush().map_err(|e| e.to_string())?;

    // 3. Create RTMP client session
    let config = ClientSessionConfig::new();
    let (mut session, initial) =
        ClientSession::new(config).map_err(|e| format!("Session init failed: {:?}", e))?;
    send_session_results(&mut writer, initial)?;

    // 4. Request connection to the RTMP application
    let conn_result = session
        .request_connection(app_name)
        .map_err(|e| format!("Connection request failed: {:?}", e))?;
    send_session_result(&mut writer, conn_result)?;

    // 5. Session loop — wait for ConnectionRequestAccepted, then PublishRequestAccepted
    let mut publish_accepted = false;
    let mut timestamp_ms: u32 = 0;
    let chunk_interval = std::time::Duration::from_millis(20);

    // Set up cpal for mic capture (resampled to 44100Hz mono f32)
    let host_cpal = cpal::default_host();
    let mic_device = host_cpal.default_input_device();
    let mic_buf: Arc<Mutex<Vec<f32>>> = Arc::new(Mutex::new(Vec::new()));
    let mic_buf_cpal = Arc::clone(&mic_buf);
    let _mic_stream = mic_device.and_then(|dev| {
        let cfg = dev.default_input_config().ok()?;
        let channels = cfg.channels() as usize;
        let input_rate = cfg.sample_rate();
        let step = (input_rate as f64 / 44100.0_f64).max(1.0);
        let buf = Arc::clone(&mic_buf_cpal);
        dev.build_input_stream(
            &cfg.into(),
            move |data: &[f32], _| {
                let mut b = buf.lock().unwrap();
                let mut i = 0.0_f64;
                while i < data.len() as f64 {
                    let idx = i as usize;
                    let mono = if channels > 1 {
                        let start = (idx / channels) * channels;
                        (0..channels.min(data.len() - start))
                            .map(|c| data[start + c])
                            .sum::<f32>()
                            / channels as f32
                    } else {
                        data[idx]
                    };
                    b.push(mono);
                    i += step * channels as f64;
                }
            },
            |e| eprintln!("cpal stream error: {}", e),
            None,
        )
        .ok()
    });
    if let Some(ref s) = _mic_stream {
        let _ = s.play();
    }

    let target_chunk = (44100 / 50) as usize; // 20ms @ 44100Hz = 882 samples

    // Windows: H.264 + AAC encoder state, initialized lazily after first frame capture.
    #[cfg(windows)]
    let mut h264_encoder: Option<windows::Win32::Media::MediaFoundation::IMFTransform> = None;
    #[cfg(windows)]
    let mut aac_encoder: Option<windows::Win32::Media::MediaFoundation::IMFTransform> = None;
    #[cfg(windows)]
    let mut video_headers_sent = false;
    #[cfg(windows)]
    let mut audio_header_sent = false;
    #[cfg(windows)]
    let mut last_video_time = Instant::now();
    #[cfg(windows)]
    let video_interval = std::time::Duration::from_millis(33); // ~30 fps
    #[cfg(windows)]
    let mut video_frame_count: u64 = 0;
    #[cfg(windows)]
    let mut aac_timestamp: i64 = 0;

    set_loop_timeout();

    // Send AAC sequence header once publishing is accepted (non-Windows falls back to raw PCM)
    let mut aac_seq_sent = false;

    loop {
        if stop_flag.load(Ordering::Relaxed) {
            break;
        }

        // Read available server data (non-blocking with short timeout)
        let mut buf = vec![0u8; 4096];
        match reader.read(&mut buf) {
            Ok(0) => break, // server closed connection
            Ok(n) => {
                let results = session
                    .handle_input(&buf[..n])
                    .map_err(|e| format!("RTMP error: {:?}", e))?;
                for result in results {
                    match result {
                        ClientSessionResult::OutboundResponse(packet) => {
                            writer.write_all(&packet.bytes).map_err(|e| e.to_string())?;
                            writer.flush().map_err(|e| e.to_string())?;
                        }
                        ClientSessionResult::RaisedEvent(event) => match event {
                            ClientSessionEvent::ConnectionRequestAccepted => {
                                let pub_result = session
                                    .request_publishing(
                                        stream_key.clone(),
                                        PublishRequestType::Live,
                                    )
                                    .map_err(|e| format!("Publish request failed: {:?}", e))?;
                                send_session_result(&mut writer, pub_result)?;
                            }
                            ClientSessionEvent::PublishRequestAccepted => {
                                publish_accepted = true;
                                let _ = app.emit(
                                    "stream:live",
                                    serde_json::json!({ "platform": platform }),
                                );
                                let _ = app.emit(
                                    "stream:status_changed",
                                    serde_json::json!({
                                        "status": "live",
                                        "platform": platform,
                                    }),
                                );
                            }
                            ClientSessionEvent::ConnectionRequestRejected { description } => {
                                return Err(format!(
                                        "Streaming server rejected the connection: {}. Check your stream key.",
                                        description
                                    ));
                            }
                            ClientSessionEvent::UnhandleableOnStatusCode { code } => {
                                if code.contains("error") || code.contains("Error") {
                                    return Err(format!(
                                            "Streaming server returned an error ({}). Check your stream key.",
                                            code
                                        ));
                                }
                            }
                            _ => {}
                        },
                        _ => {}
                    }
                }
            }
            Err(ref e)
                if e.kind() == std::io::ErrorKind::WouldBlock
                    || e.kind() == std::io::ErrorKind::TimedOut =>
            {
                // No data ready — fall through to media send
            }
            Err(e) => return Err(friendly_rtmp_error(&e.to_string())),
        }

        if !publish_accepted {
            std::thread::sleep(chunk_interval);
            continue;
        }

        // ── Windows: video frame (H.264) every ~33ms ─────────────────────────
        #[cfg(windows)]
        {
            if last_video_time.elapsed() >= video_interval {
                last_video_time = Instant::now();

                match unsafe { capture_app_frame() } {
                    None => {
                        // Window not found or minimized
                        let _ = app.emit("stream:window_minimized", serde_json::json!({}));
                    }
                    Some((bgra, width, height)) => {
                        // Initialize H.264 encoder on first valid frame
                        if h264_encoder.is_none() {
                            match unsafe { create_h264_encoder(width, height, 30, 2_500_000) } {
                                Ok(enc) => {
                                    h264_encoder = Some(enc);
                                }
                                Err(e) => {
                                    eprintln!("[stream] H264 encoder init: {e}");
                                }
                            }
                        }

                        if let Some(ref enc) = h264_encoder {
                            let nv12 = bgra_to_nv12_stream(&bgra, width as usize, height as usize);
                            let frame_dur = 10_000_000u64 / 30; // 100ns units
                            let ts = video_frame_count as i64 * frame_dur as i64;
                            match unsafe { encode_h264_frame(enc, &nv12, ts, frame_dur as i64) } {
                                Ok(annexb) if !annexb.is_empty() => {
                                    let nalus = parse_annexb(&annexb);
                                    if nalus.is_empty() {
                                        video_frame_count += 1;
                                        continue;
                                    }

                                    // Extract SPS/PPS from first keyframe and send sequence header
                                    if !video_headers_sent {
                                        let sps = nalus
                                            .iter()
                                            .find(|n| !n.is_empty() && (n[0] & 0x1F) == 7);
                                        let pps = nalus
                                            .iter()
                                            .find(|n| !n.is_empty() && (n[0] & 0x1F) == 8);
                                        if let (Some(sps), Some(pps)) = (sps, pps) {
                                            let hdr = rtmp_avc_sequence_header(sps, pps);
                                            let vr = session
                                                .publish_video_data(
                                                    Bytes::from(hdr),
                                                    RtmpTimestamp::new(0),
                                                    false,
                                                )
                                                .map_err(|e| {
                                                    format!("Video header publish failed: {:?}", e)
                                                })?;
                                            send_session_result(&mut writer, vr)?;
                                            writer.flush().map_err(|e| e.to_string())?;
                                            video_headers_sent = true;
                                        }
                                    }

                                    if video_headers_sent {
                                        // IDR frames have NALU type 5
                                        let is_keyframe = nalus
                                            .iter()
                                            .any(|n| !n.is_empty() && (n[0] & 0x1F) == 5);
                                        // Filter to non-SPS/PPS NALUs for the data packet
                                        let data_nalus: Vec<Vec<u8>> = nalus
                                            .into_iter()
                                            .filter(|n| {
                                                !n.is_empty()
                                                    && (n[0] & 0x1F) != 7
                                                    && (n[0] & 0x1F) != 8
                                            })
                                            .collect();
                                        if !data_nalus.is_empty() {
                                            let pkt =
                                                rtmp_avc_nalu_packet(&data_nalus, is_keyframe);
                                            let ts_ms = (video_frame_count * 1000 / 30) as u32;
                                            let vr = session
                                                .publish_video_data(
                                                    Bytes::from(pkt),
                                                    RtmpTimestamp::new(ts_ms),
                                                    false,
                                                )
                                                .map_err(|e| {
                                                    format!("Video publish failed: {:?}", e)
                                                })?;
                                            send_session_result(&mut writer, vr)?;
                                            writer.flush().map_err(|e| e.to_string())?;
                                        }
                                    }
                                }
                                Ok(_) => {} // encoder buffering, no output yet
                                Err(e) => eprintln!("[stream] H264 encode: {e}"),
                            }
                            video_frame_count += 1;
                        }
                    }
                }
            }
        }

        // ── Audio chunk ───────────────────────────────────────────────────────
        let chunk = {
            let mut b = mic_buf.lock().unwrap();
            if b.len() < target_chunk {
                std::thread::sleep(chunk_interval);
                continue;
            }
            b.drain(..target_chunk).collect::<Vec<f32>>()
        };

        if MIC_MUTED.load(Ordering::Relaxed) {
            timestamp_ms = timestamp_ms.wrapping_add(20);
            continue;
        }

        // Convert f32 samples to i16 PCM
        let pcm_i16: Vec<i16> = chunk
            .iter()
            .map(|&s| (s.clamp(-1.0, 1.0) * 32767.0) as i16)
            .collect();

        // ── Windows: AAC-encoded audio ────────────────────────────────────────
        #[cfg(windows)]
        {
            // Initialize AAC encoder on first use
            if aac_encoder.is_none() {
                match unsafe { create_aac_encoder() } {
                    Ok(enc) => {
                        aac_encoder = Some(enc);
                    }
                    Err(e) => {
                        eprintln!("[stream] AAC encoder init: {e}");
                    }
                }
            }

            // Send AAC sequence header once
            if aac_encoder.is_some() && !aac_seq_sent {
                let hdr = rtmp_aac_sequence_header();
                let ar = session
                    .publish_audio_data(Bytes::from(hdr), RtmpTimestamp::new(0), false)
                    .map_err(|e| format!("AAC header publish failed: {:?}", e))?;
                send_session_result(&mut writer, ar)?;
                writer.flush().map_err(|e| e.to_string())?;
                aac_seq_sent = true;
                audio_header_sent = true;
            }

            if let Some(ref enc) = aac_encoder {
                if audio_header_sent {
                    let chunk_dur = (pcm_i16.len() as i64 * 10_000_000) / 44100;
                    match unsafe { encode_aac_chunk(enc, &pcm_i16, aac_timestamp, chunk_dur) } {
                        Ok(aac_data) if !aac_data.is_empty() => {
                            let pkt = rtmp_aac_raw_packet(&aac_data);
                            let ar = session
                                .publish_audio_data(
                                    Bytes::from(pkt),
                                    RtmpTimestamp::new(timestamp_ms),
                                    false,
                                )
                                .map_err(|e| format!("AAC audio publish failed: {:?}", e))?;
                            send_session_result(&mut writer, ar)?;
                            writer.flush().map_err(|e| e.to_string())?;
                        }
                        Ok(_) => {} // encoder buffering
                        Err(e) => eprintln!("[stream] AAC encode: {e}"),
                    }
                    aac_timestamp += chunk_dur;
                }
            }
        }

        // ── Non-Windows fallback: raw LPCM audio ─────────────────────────────
        #[cfg(not(windows))]
        {
            let mut audio_payload = Vec::with_capacity(1 + pcm_i16.len() * 2);
            audio_payload.push(0b0011_1100u8); // LPCM, 44100Hz, 16-bit, mono
            for s in &pcm_i16 {
                audio_payload.extend_from_slice(&s.to_le_bytes());
            }
            let audio_result = session
                .publish_audio_data(
                    Bytes::from(audio_payload),
                    RtmpTimestamp::new(timestamp_ms),
                    false,
                )
                .map_err(|e| format!("Audio publish failed: {:?}", e))?;
            send_session_result(&mut writer, audio_result)?;
            writer.flush().map_err(|e| e.to_string())?;
        }

        timestamp_ms = timestamp_ms.wrapping_add(20);
        std::thread::sleep(chunk_interval);
    }

    Ok(())
}

fn send_session_results(
    writer: &mut impl Write,
    results: Vec<ClientSessionResult>,
) -> Result<(), String> {
    for result in results {
        if let ClientSessionResult::OutboundResponse(packet) = result {
            writer.write_all(&packet.bytes).map_err(|e| e.to_string())?;
        }
    }
    writer.flush().map_err(|e| e.to_string())
}

fn send_session_result(writer: &mut impl Write, result: ClientSessionResult) -> Result<(), String> {
    if let ClientSessionResult::OutboundResponse(packet) = result {
        writer.write_all(&packet.bytes).map_err(|e| e.to_string())?;
        writer.flush().map_err(|e| e.to_string())?;
    }
    Ok(())
}
