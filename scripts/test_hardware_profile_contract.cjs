#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');

const hardware = read('src-tauri', 'src', 'commands', 'hardware_scan.rs');
const lib = read('src-tauri', 'src', 'lib.rs');
const pkg = JSON.parse(read('package.json'));

assert.match(hardware, /pub struct SharedHardwareProfile/, 'shared hardware profile contract missing');
assert.match(hardware, /pub struct SharedGpuProfile/, 'shared GPU profile contract missing');
for (const field of [
  'cpu_name',
  'cpu_cores',
  'ram_total_mb',
  'disk_free_gb',
  'os',
  'architecture',
  'gpus',
  'primary_gpu_vendor',
  'supported_acceleration',
  'mac_unified_memory',
  'arm_ai_chip',
  'capability_tier',
  'hardware_note',
]) {
  assert.match(hardware, new RegExp(`pub ${field}:`), `shared hardware profile missing ${field}`);
}

assert.match(hardware, /fn infer_gpu_vendor/, 'GPU vendor inference missing');
assert.match(hardware, /"nvidia"/, 'NVIDIA vendor support missing');
assert.match(hardware, /"amd"/, 'AMD vendor support missing');
assert.match(hardware, /"intel"/, 'Intel vendor support missing');
assert.match(hardware, /"apple"/, 'Apple/macOS vendor support missing');
assert.match(hardware, /"arm_ai"/, 'ARM AI chip support missing');
assert.match(hardware, /"cuda"/, 'CUDA acceleration support missing');
assert.match(hardware, /"rocm"/, 'ROCm acceleration support missing');
assert.match(hardware, /"directml"/, 'DirectML acceleration support missing');
assert.match(hardware, /"openvino"/, 'OpenVINO acceleration support missing');
assert.match(hardware, /"metal"/, 'Metal acceleration support missing');
assert.match(hardware, /"coreml"/, 'CoreML acceleration support missing');
assert.match(hardware, /"npu"/, 'NPU acceleration support missing');
assert.match(hardware, /"unified_memory"/, 'macOS unified memory support missing');
assert.match(hardware, /pub async fn get_shared_hardware_profile/, 'shared hardware profile command missing');
assert.match(lib, /commands::hardware_scan::get_shared_hardware_profile/, 'shared hardware command must be registered');
assert.equal(
  pkg.scripts['test:hardware-profile'],
  'node scripts/test_hardware_profile_contract.cjs',
  'package.json must expose test:hardware-profile',
);

console.log('PASS: shared hardware profile covers CPU, RAM, disk, OS, architecture, GPU vendors, and acceleration guidance.');
