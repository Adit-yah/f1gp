import json
import math
import sys
import wave
import numpy as np

SR = 48000
FPS = 30.0
TELEMETRY_PATH = sys.argv[1] if len(sys.argv) > 1 else 'telemetry.json'
OUT_WAV = sys.argv[2] if len(sys.argv) > 2 else 'showcase_audio.wav'

with open(TELEMETRY_PATH, 'r', encoding='utf-8') as f:
    frames = sorted(json.load(f), key=lambda r: r['t'])

DUR = max(96.0, len(frames) / FPS)
N = int(round(DUR * SR))
L = np.zeros(N, dtype=np.float64)
R = np.zeros(N, dtype=np.float64)
rng = np.random.default_rng(42)

def add_stereo(start_s, sig_l, sig_r=None):
    if sig_r is None:
        sig_r = sig_l
    i0 = int(round(start_s * SR))
    if i0 >= N:
        return
    n = min(len(sig_l), N - i0)
    if i0 < 0:
        off = -i0
        n = min(len(sig_l) - off, N)
        if n <= 0:
            return
        L[0:n] += sig_l[off:off+n]
        R[0:n] += sig_r[off:off+n]
    elif n > 0:
        L[i0:i0+n] += sig_l[:n]
        R[i0:i0+n] += sig_r[:n]

def one_pole_lp(x, cutoff):
    rc = 1.0 / (2.0 * math.pi * cutoff)
    dt = 1.0 / SR
    a = dt / (rc + dt)
    y = np.empty_like(x)
    acc = 0.0
    for i in range(len(x)):
        acc += a * (x[i] - acc)
        y[i] = acc
    return y

def synth_boom(dur=1.4, f0=115.0, f1=32.0, amp=0.45):
    nn = int(dur * SR)
    tt = np.arange(nn) / SR
    freq = f1 + (f0 - f1) * np.exp(-tt * 8.0)
    phase = np.cumsum(2 * math.pi * freq / SR)
    sub = np.tanh(1.6 * np.sin(phase)) * np.exp(-tt * 2.8) * amp
    punch = rng.standard_normal(nn) * np.exp(-tt * 22.0) * 0.22
    return sub + punch

def synth_whoosh(dur=0.40, pan=0.0, amp=0.18):
    nn = int(dur * SR)
    tt = np.arange(nn) / SR
    nz = rng.standard_normal(nn)
    f = 220.0 + 1600.0 * np.sin(math.pi * tt / dur) ** 2
    ph = np.cumsum(2 * math.pi * f / SR)
    sweep = np.sin(ph) * 0.15 + one_pole_lp(nz, 1800.0) * 0.85
    w = np.sin(math.pi * tt / dur) ** 1.5 * amp
    sig = sweep * w
    return sig * math.sqrt(0.5 * (1.0 - pan)), sig * math.sqrt(0.5 * (1.0 + pan))

def light_beep(ts, idx):
    dur = 0.22
    nn = int(dur * SR)
    tt = np.arange(nn) / SR
    freq = 660.0 + idx * 35.0
    tone = (np.sin(2 * math.pi * freq * tt) + 0.25 * np.sin(4 * math.pi * freq * tt)) * np.exp(-tt * 14.0) * 0.28
    nz = rng.standard_normal(nn) * np.exp(-tt * 60.0) * 0.10
    add_stereo(ts, tone + nz)

# --- 1. Detect exact events from live telemetry ---
prev_lights = 0
prev_phase = ''
prev_cam = -1
prev_gear = 1
go_times = []

for fr in frames:
    ts = fr['t']
    lights = fr.get('lights', 0)
    phase = fr.get('phase', '')
    cam = fr.get('camMode', -1)
    gear = fr.get('gear', 1)

    if lights > prev_lights and lights <= 5:
        light_beep(ts, lights - 1)
    if (prev_lights > 0 and lights == 0 and ts > 2.0) or (prev_phase == 'countdown' and phase == 'racing'):
        if not go_times or ts - go_times[-1] > 3.0:
            go_times.append(ts)
            add_stereo(ts, synth_boom(1.5, 130.0, 32.0, 0.50))
    if cam != prev_cam and cam >= 0 and prev_cam >= 0:
        wl, wr = synth_whoosh(0.36, -0.35 if cam % 2 == 0 else 0.35, 0.18)
        add_stereo(max(0.0, ts - 0.10), wl, wr)
    if gear > prev_gear and ts > 18.0:
        # Crisp F1 seamless-shift pop
        sn = int(0.06 * SR)
        tt = np.arange(sn) / SR
        pop = rng.standard_normal(sn) * np.exp(-tt * 45.0) * 0.14
        add_stereo(ts, pop)

    prev_lights = lights
    prev_phase = phase
    prev_cam = cam
    prev_gear = gear

# Accent booms on section transitions
for bt in [8.4, 14.8, 18.0, 90.0]:
    if bt < DUR:
        add_stereo(bt, synth_boom(1.5, 110.0, 30.0, 0.42))

# --- 2. Continuous V6 Hybrid Engine + Tire/Curb SFX from frame telemetry ---
frame_t = np.array([fr['t'] for fr in frames], dtype=np.float64)
frame_rpm = np.array([max(4000.0, float(fr.get('rpm', 4200))) for fr in frames], dtype=np.float64)
frame_spd = np.array([float(fr.get('speedKmh', 0)) for fr in frames], dtype=np.float64)
frame_slip = np.array([float(fr.get('slip', 0)) for fr in frames], dtype=np.float64)
frame_curb = np.array([1.0 if fr.get('surface') == 'curb' else 0.0 for fr in frames], dtype=np.float64)

t_samp = np.arange(N, dtype=np.float64) / SR
rpm = np.interp(t_samp, frame_t, frame_rpm)
spd = np.interp(t_samp, frame_t, frame_spd)
slip = np.interp(t_samp, frame_t, frame_slip)
curb = np.interp(t_samp, frame_t, frame_curb)

# Override teaser 4..18s RPM curve for dramatic launch + cruise sound
def set_teaser_rpm(t0, t1, r0, r1):
    i0, i1 = int(t0 * SR), int(t1 * SR)
    if i1 > i0:
        rpm[i0:i1] = np.linspace(r0, r1, i1 - i0)

set_teaser_rpm(2.2, 4.0, 5200, 12200)
set_teaser_rpm(4.0, 5.4, 12200, 14600)
set_teaser_rpm(5.4, 7.0, 9800, 14300)
set_teaser_rpm(7.0, 8.2, 10200, 13600)
set_teaser_rpm(8.2, 14.5, 6800, 7400)
set_teaser_rpm(14.5, 18.0, 11200, 13800)

# Camera-dependent engine character & volume
cam_arr = np.interp(t_samp, frame_t, np.array([fr.get('camMode', 1) for fr in frames], dtype=np.float64))
eng_gain = np.where(t_samp < 4.0, 0.14, np.where(t_samp < 18.0, 0.24, 0.34))
# Cockpit / helmet / bumper are closer to intake & engine
eng_gain = np.where((t_samp >= 18.0) & (np.isin(np.round(cam_arr), [0, 3, 4])), 0.40, eng_gain)
# Fade engine down during menu (18..22.5s) and outro (90..96s)
eng_gain = np.where((t_samp >= 18.0) & (t_samp < 22.2), 0.10, eng_gain)
eng_gain = np.where(t_samp >= 90.0, eng_gain * np.clip(1.0 - (t_samp - 90.0) / 3.0, 0.0, 1.0), eng_gain)

f_eng = rpm / 60.0 * 3.0
ph1 = np.cumsum(2 * math.pi * f_eng / SR)
ph2 = np.cumsum(2 * math.pi * (f_eng * 0.502) / SR)
ph3 = np.cumsum(2 * math.pi * (f_eng * 2.0) / SR)
saw1 = 2.0 * ((ph1 / (2 * math.pi)) % 1.0) - 1.0
saw2 = 2.0 * ((ph2 / (2 * math.pi)) % 1.0) - 1.0
sq3 = np.where(np.sin(ph3) >= 0.0, 1.0, -1.0)

raw_eng = 0.52 * saw1 + 0.30 * saw2 + 0.10 * sq3
shaped_eng = one_pole_lp(np.tanh(2.5 * raw_eng), 2100.0)
turbo = np.sin(np.cumsum(2 * math.pi * (2400.0 + rpm * 0.28) / SR)) * 0.04 * np.clip((rpm - 7000.0) / 7000.0, 0.0, 1.0)
intake = one_pole_lp(rng.standard_normal(N), 3200.0) * 0.08 * np.clip((rpm - 6000.0) / 8000.0, 0.0, 1.0)
wind = one_pole_lp(rng.standard_normal(N), 550.0) * 0.11 * np.clip((spd - 140.0) / 190.0, 0.0, 1.0)

# Curb rumble & tire scrub
curb_rumble = (0.5 + 0.5 * np.sin(2 * math.pi * 24.0 * t_samp)) * one_pole_lp(rng.standard_normal(N), 200.0) * curb * 0.22
tire_scrub = one_pole_lp(rng.standard_normal(N), 1400.0) * np.clip((slip - 0.12) * 1.4, 0.0, 0.18)

car_mix = (shaped_eng + turbo + intake) * eng_gain + wind + curb_rumble + tire_scrub
L += car_mix
R += car_mix

# --- 3. Driving Cinematic Synth Score (124 BPM, D minor) ---
BPM = 124.0
BEAT = 60.0 / BPM
chords = [
    (146.83, [293.66, 349.23, 440.00]),  # Dm
    (116.54, [233.08, 293.66, 349.23]),  # Bb
    (130.81, [261.63, 329.63, 392.00]),  # C
    (110.00, [220.00, 261.63, 329.63]),  # Am
]
music_L = np.zeros(N, dtype=np.float64)
music_R = np.zeros(N, dtype=np.float64)

bar_dur = 4.0 * BEAT
t_cur = 4.0
bar_idx = 0
while t_cur < DUR - 3.5:
    bass_f, triad = chords[bar_idx % 4]
    b_len = min(bar_dur, (DUR - 3.0) - t_cur)
    if b_len <= 0.1:
        break
    nn = int(b_len * SR)
    tb = np.arange(nn) / SR
    pad_l = np.zeros(nn)
    pad_r = np.zeros(nn)
    for fi, f in enumerate(triad):
        det = 1.0 + (fi - 1) * 0.0035
        pad_l += 0.30 * np.sin(2 * math.pi * f * det * tb) + 0.10 * np.sin(2 * math.pi * f * 2.0 * tb)
        pad_r += 0.30 * np.sin(2 * math.pi * f / det * tb) + 0.10 * np.sin(2 * math.pi * f * 2.0 * tb)
    pad_env = np.minimum(1.0, tb / 0.15) * np.minimum(1.0, (b_len - tb) / 0.2)
    # Keep music balanced underneath the real engine during live gameplay (26..90s)
    energy = 0.20 if t_cur < 18.0 else (0.12 if t_cur < 26.0 else 0.15)
    if t_cur >= 90.0:
        energy *= max(0.0, 1.0 - (t_cur - 90.0) / 4.5)
    i0 = int(t_cur * SR)
    n_add = min(nn, N - i0)
    music_L[i0:i0+n_add] += (pad_l * pad_env * energy)[:n_add]
    music_R[i0:i0+n_add] += (pad_r * pad_env * energy)[:n_add]

    # 8th-note bass pulse
    step = BEAT * 0.5
    for s in range(int(round(b_len / step))):
        ts = t_cur + s * step
        if ts >= DUR - 4.0:
            break
        sn = int(step * 0.90 * SR)
        ts_arr = np.arange(sn) / SR
        bf = bass_f * 0.5
        saw = 2.0 * ((bf * ts_arr) % 1.0) - 1.0
        bass = np.tanh(1.6 * (0.65 * np.sin(2 * math.pi * bf * ts_arr) + 0.35 * saw))
        benv = np.exp(-ts_arr * 9.0) * (0.14 if ts < 18.0 else 0.10)
        bi0 = int(ts * SR)
        bn = min(sn, N - bi0)
        music_L[bi0:bi0+bn] += (bass * benv)[:bn]
        music_R[bi0:bi0+bn] += (bass * benv)[:bn]

    # Subtle driving kick during race & teaser peaks
    if (8.0 <= t_cur < 18.0) or (26.5 <= t_cur < 90.0):
        for b in range(4):
            tb_beat = t_cur + b * BEAT
            kn = int(0.24 * SR)
            tk = np.arange(kn) / SR
            kf = 42.0 + 120.0 * np.exp(-tk * 38.0)
            kick = np.tanh(1.4 * np.sin(np.cumsum(2 * math.pi * kf / SR))) * np.exp(-tk * 12.0) * 0.20
            ki0 = int(tb_beat * SR)
            kadd = min(kn, N - ki0)
            if kadd > 0:
                music_L[ki0:ki0+kadd] += kick[:kadd]
                music_R[ki0:ki0+kadd] += kick[:kadd]

    t_cur += bar_dur
    bar_idx += 1

L += music_L
R += music_R

peak = max(np.max(np.abs(L)), np.max(np.abs(R)), 1e-6)
L = np.tanh(L / max(1.0, peak * 0.85) * 0.92) * 0.92
R = np.tanh(R / max(1.0, peak * 0.85) * 0.92) * 0.92

fade_in = min(N, int(0.08 * SR))
fade_out = min(N, int(0.8 * SR))
L[:fade_in] *= np.linspace(0.0, 1.0, fade_in)
R[:fade_in] *= np.linspace(0.0, 1.0, fade_in)
L[-fade_out:] *= np.linspace(1.0, 0.0, fade_out)
R[-fade_out:] *= np.linspace(1.0, 0.0, fade_out)

interleaved = np.empty(N * 2, dtype=np.int16)
interleaved[0::2] = np.clip(L * 32767.0, -32767, 32767).astype(np.int16)
interleaved[1::2] = np.clip(R * 32767.0, -32767, 32767).astype(np.int16)

with wave.open(OUT_WAV, 'wb') as wf:
    wf.setnchannels(2)
    wf.setsampwidth(2)
    wf.setframerate(SR)
    wf.writeframes(interleaved.tobytes())

print(f'Audio synthesized: {OUT_WAV} ({DUR:.1f}s)')
