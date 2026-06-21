# AV/EDR Recovery Runbooks

Last updated: June 21, 2026

Use these runbooks when More AI is installed but enterprise security software, database recovery, or provider connectivity blocks a feature. Do not ask end users to run shell commands as a first step.

## Quarantined Or Blocked Key Database

Symptoms:
- App-level banner says API key storage is degraded or warning.
- Settings > Database Health shows `keys.db` missing, readonly, locked, or `keys.live-recovery.db` active.
- Provider keys cannot be saved or read.

Recovery:
1. Open Settings > Database Health and copy the redacted report.
2. Check the AV/EDR console for actions against `keys.db`, `keys.db-wal`, `keys.db-shm`, `keys.live-recovery.db`, or `keys.meta`.
3. Restore the DB files from quarantine or a verified backup before re-saving keys.
4. Allowlist `MoreAI.exe`, the app-data DB folder, and the extracted Python runtime folder.
5. Restart More AI and confirm Database Health is green or clearly reports active recovery.

Fallback:
- Local/keyless features should still work.
- Provider/API models should be treated as unavailable until keys are restored or re-saved.

## Empty Key Recovery Database

Symptoms:
- `keys.live-recovery.db` is active.
- Key-store health warns that the profile previously stored keys but the active recovery DB has no key records.

Recovery:
1. Treat this as possible quarantine or file removal, not a successful key recovery.
2. Restore the previous `keys.db` family from backup/quarantine if available.
3. If no backup exists, re-save provider keys through the normal UI after AV allowlisting is fixed.

Fallback:
- Saved model catalog rows can remain, but API-backed routes cannot be trusted until key storage is healthy.

## Outbound Socket Block Or Error 10013

Symptoms:
- Provider scan fails with Windows socket error 10013, access permission, repeated timeout, DNS failure, or TLS inspection error.
- Key save still reports success.

Recovery:
1. Confirm the key was saved separately from the scan.
2. Allow outbound HTTPS to the provider domain from `MoreAI.exe`.
3. If TLS inspection is used, verify enterprise root certificates are trusted by the Windows profile.
4. Retry Scan Available Models only after the network policy is fixed.

Fallback:
- Existing saved keys remain in `keys.db`.
- Local models and offline DugBee skills remain available.

## DPAPI Or Encrypted Key Verification Failure

Symptoms:
- Saving an API key returns a verified failure mentioning encrypted key storage or security software.
- Existing provider requests report that a key must be re-saved.

Recovery:
1. Open Settings > Database Health and check key-store status.
2. Confirm AV/EDR did not block writes to `keys.db` or app data.
3. Re-save the provider key after allowlisting is fixed.
4. If failures continue on the same Windows profile, collect the redacted Database Health report for support.

Fallback:
- Do not mark provider models healthy when key verification fails.

## Python Sidecar Runtime Failure

Symptoms:
- Local feature server reports missing runtime, failed startup, or unhealthy localhost service.
- Clean install cannot use local voice, music, translation, document extraction, or other sidecar-backed features.

Recovery:
1. Confirm the installer included `python_env.zip` and the expected resource manifest.
2. Check AV/EDR actions against `%USERPROFILE%\.more_ai\python_embed\`.
3. Allowlist the extracted runtime folder and More AI owned Python processes.
4. Restart the feature from the UI repair/setup control.

Fallback:
- Features not using that sidecar should remain available.
- Hosted/API models can still work if key storage and network policy are healthy.

## Provider Outage Or Provider Auth Failure

Symptoms:
- One provider returns 401, 403, 429, 5xx, or model-not-found errors.
- Other providers or local models still work.

Recovery:
1. Re-check the provider key and account permissions.
2. For 429, wait before rescanning or sending more requests.
3. For 5xx/provider outage, route to another configured provider or a local model.
4. Do not delete saved keys because a scan or request failed.

Fallback:
- DugBee should give an actionable message and continue using local skills where possible.
