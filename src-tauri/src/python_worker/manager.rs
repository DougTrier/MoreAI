use tokio::process::Command;
use std::process::Stdio;
use anyhow::Result;

pub struct PythonWorkerManager {
    child: tokio::process::Child,
}

impl PythonWorkerManager {
    pub async fn spawn_worker(script_path: &str) -> Result<Self> {
        let mut cmd = Command::new("python3");
        cmd.arg(script_path)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        #[cfg(windows)] { cmd.creation_flags(0x08000000); }
        let mut child = cmd.spawn()?;

        Ok(PythonWorkerManager { child })
    }

    pub async fn terminate(&mut self) -> Result<()> {
        self.child.kill().await?;
        Ok(())
    }
}