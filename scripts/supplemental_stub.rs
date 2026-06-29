use std::env;
use std::fs::{self, File};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::Path;
use std::process::{self, Command};

const MAGIC: &[u8; 16] = b"MOREAI_SUPP_V1!!";
const TRAILER_LEN: u64 = 24;

fn main() {
    if let Err(err) = run() {
        eprintln!("More AI Supplemental install failed: {err}");
        message_box("More AI Supplemental", &format!("Install failed:\n\n{err}"));
        process::exit(1);
    }

    message_box(
        "More AI Supplemental",
        "More AI Supplemental installed successfully.",
    );
}

fn run() -> Result<(), String> {
    let current_exe =
        env::current_exe().map_err(|err| format!("Could not locate installer EXE: {err}"))?;
    let temp_root = env::temp_dir().join(format!("MoreAISupplemental-{}", process::id()));
    let payload_zip = temp_root.join("supplemental_payload.zip");
    let payload_dir = temp_root.join("payload");

    if temp_root.exists() {
        fs::remove_dir_all(&temp_root)
            .map_err(|err| format!("Could not clear temporary folder {temp_root:?}: {err}"))?;
    }
    fs::create_dir_all(&payload_dir)
        .map_err(|err| format!("Could not create temporary folder {payload_dir:?}: {err}"))?;

    extract_appended_payload(&current_exe, &payload_zip)?;
    expand_archive(&payload_zip, &payload_dir)?;

    let install_script = payload_dir.join("install_supplemental.ps1");
    if !install_script.exists() {
        return Err(format!(
            "Payload did not contain installer script: {}",
            install_script.display()
        ));
    }

    let status = Command::new("powershell.exe")
        .arg("-NoProfile")
        .arg("-ExecutionPolicy")
        .arg("Bypass")
        .arg("-File")
        .arg(&install_script)
        .status()
        .map_err(|err| format!("Could not start PowerShell installer: {err}"))?;

    if !status.success() {
        return Err(format!(
            "PowerShell installer exited with code {:?}",
            status.code()
        ));
    }

    Ok(())
}

fn extract_appended_payload(exe_path: &Path, output_path: &Path) -> Result<(), String> {
    let mut exe = File::open(exe_path)
        .map_err(|err| format!("Could not open installer EXE {}: {err}", exe_path.display()))?;
    let exe_len = exe
        .metadata()
        .map_err(|err| format!("Could not read installer metadata: {err}"))?
        .len();

    if exe_len < TRAILER_LEN {
        return Err("Installer payload trailer is missing.".to_string());
    }

    exe.seek(SeekFrom::End(-(MAGIC.len() as i64)))
        .map_err(|err| format!("Could not seek to payload marker: {err}"))?;
    let mut marker = [0u8; 16];
    exe.read_exact(&mut marker)
        .map_err(|err| format!("Could not read payload marker: {err}"))?;
    if &marker != MAGIC {
        return Err("Installer payload marker is invalid.".to_string());
    }

    exe.seek(SeekFrom::End(-(TRAILER_LEN as i64)))
        .map_err(|err| format!("Could not seek to payload length: {err}"))?;
    let mut len_bytes = [0u8; 8];
    exe.read_exact(&mut len_bytes)
        .map_err(|err| format!("Could not read payload length: {err}"))?;
    let payload_len = u64::from_le_bytes(len_bytes);
    let payload_start = exe_len
        .checked_sub(TRAILER_LEN)
        .and_then(|offset| offset.checked_sub(payload_len))
        .ok_or_else(|| "Installer payload length is invalid.".to_string())?;

    exe.seek(SeekFrom::Start(payload_start))
        .map_err(|err| format!("Could not seek to payload start: {err}"))?;
    let mut output = File::create(output_path).map_err(|err| {
        format!(
            "Could not create temporary payload {}: {err}",
            output_path.display()
        )
    })?;

    copy_exact(&mut exe, &mut output, payload_len)
        .map_err(|err| format!("Could not extract payload: {err}"))?;

    Ok(())
}

fn copy_exact(input: &mut File, output: &mut File, mut remaining: u64) -> io::Result<()> {
    let mut buffer = vec![0u8; 1024 * 1024];
    while remaining > 0 {
        let read_len = remaining.min(buffer.len() as u64) as usize;
        input.read_exact(&mut buffer[..read_len])?;
        output.write_all(&buffer[..read_len])?;
        remaining -= read_len as u64;
    }
    output.flush()?;
    Ok(())
}

fn expand_archive(zip_path: &Path, destination: &Path) -> Result<(), String> {
    if !zip_path.exists() {
        return Err(format!(
            "Temporary supplemental payload zip was not created: {}",
            zip_path.display()
        ));
    }

    let command = format!(
        "Expand-Archive -LiteralPath {} -DestinationPath {} -Force",
        powershell_single_quoted_path(zip_path),
        powershell_single_quoted_path(destination)
    );

    let status = Command::new("powershell.exe")
        .arg("-NoProfile")
        .arg("-ExecutionPolicy")
        .arg("Bypass")
        .arg("-Command")
        .arg(&command)
        .status()
        .map_err(|err| format!("Could not start PowerShell extraction: {err}"))?;

    if !status.success() {
        return Err(format!(
            "PowerShell extraction exited with code {:?} while expanding {} to {}",
            status.code(),
            zip_path.display(),
            destination.display()
        ));
    }

    Ok(())
}

fn powershell_single_quoted_path(path: &Path) -> String {
    let escaped = path.as_os_str().to_string_lossy().replace('\'', "''");
    format!("'{escaped}'")
}

#[cfg(windows)]
fn message_box(title: &str, text: &str) {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;

    #[link(name = "user32")]
    extern "system" {
        fn MessageBoxW(
            hwnd: *mut std::ffi::c_void,
            lp_text: *const u16,
            lp_caption: *const u16,
            u_type: u32,
        ) -> i32;
    }

    let title: Vec<u16> = OsStr::new(title).encode_wide().chain(Some(0)).collect();
    let text: Vec<u16> = OsStr::new(text).encode_wide().chain(Some(0)).collect();
    unsafe {
        MessageBoxW(std::ptr::null_mut(), text.as_ptr(), title.as_ptr(), 0x0000_0040);
    }
}

#[cfg(not(windows))]
fn message_box(_title: &str, _text: &str) {}
