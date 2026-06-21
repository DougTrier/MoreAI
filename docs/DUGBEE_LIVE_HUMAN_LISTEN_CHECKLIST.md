# DugBee Live Human-Listen Checklist

Last updated: June 21, 2026

Use this checklist on real Windows audio hardware before declaring a release candidate ready. Static contracts cannot replace this evidence because browser speech, sidecar audio, speakers, microphone permissions, and endpoint security policy all interact with the local machine.

## Setup

- [ ] Start from a fresh app launch.
- [ ] Confirm Windows output device is the intended speaker/headset.
- [ ] Confirm microphone permission is granted only when testing voice input.
- [ ] Confirm Safe Mode is off for network/weather/provider checks and on for Safe Mode fallback checks.
- [ ] Open Settings > Database Storage and confirm Unified Enterprise Health is visible.

## Local Offline-Safe Speech

- [ ] Ask: "What app is this?"
- [ ] Ask: "What time is it?"
- [ ] Ask: "What is 12 times 13?"
- [ ] Set a short timer and wait for it to ring.
- [ ] Stop Speaking while DugBee is talking and confirm DugBee returns to idle/muted state.

## Network And Provider Fallback

- [ ] With network/API keys unavailable, ask a local question and confirm DugBee still answers.
- [ ] With network blocked or disconnected, ask for weather and confirm the message names the network/provider failure and tells what still works.
- [ ] With a provider key missing, select that provider and confirm DugBee explains the missing key without deleting saved model settings.

## TTS Behavior

- [ ] Confirm primary DugBee TTS speaks at least one response.
- [ ] Stop Speaking during primary TTS and confirm audio stops promptly.
- [ ] If primary TTS is unavailable, confirm Web Speech fallback or visible text fallback works.
- [ ] Confirm DugBee does not stay stuck in thinking, speaking, or fetching after a TTS failure.

## Evidence

Record release evidence with:

- Date/time and tester.
- Windows version and audio device.
- Whether Bitdefender/EDR was enabled.
- Any quarantine, block, prompt, or firewall event.
- Pass/fail notes for each failed item and the related diagnostic bundle path.
