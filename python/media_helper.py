import json
import os
import sys
import wave
import numpy as np

def cmd_transcribe(audio_path, language="english"):
    from faster_whisper import WhisperModel

    with wave.open(audio_path, "rb") as wf:
        sr = wf.getframerate()
        channels = wf.getnchannels()
        raw = wf.readframes(wf.getnframes())
    audio = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
    if channels > 1:
        audio = audio.reshape(-1, channels).mean(axis=1)
    audio_dur = len(audio) / float(sr) if sr else 0.0

    model_size = "small"
    lang_arg = "en" if language in ("english", "en") else None
    initial_prompt = None
    if language in ("hinglish", "hindi"):
        # Encourage Romanized Hinglish output rather than Devanagari script
        initial_prompt = "Hinglish casual conversation in Roman script, yaar, bhai, gym, set, rep, achha."

    model = WhisperModel(model_size, device="cpu", compute_type="int8", cpu_threads=4)
    segments, info = model.transcribe(
        audio,
        language=lang_arg,
        word_timestamps=True,
        vad_filter=True,
        initial_prompt=initial_prompt,
    )

    words = []
    full_text = []
    for seg in segments:
        text = (seg.text or "").strip()
        if text:
            full_text.append(text)
        if seg.words:
            for w in seg.words:
                wt = (w.word or "").strip()
                if not wt:
                    continue
                words.append({
                    "text": wt,
                    "start": round(float(w.start), 3),
                    "end": round(float(w.end), 3),
                    "prob": round(float(getattr(w, "probability", 1.0)), 3),
                })

    result = {
        "language": getattr(info, "language", language),
        "audio_duration_secs": round(float(getattr(info, "duration", 0.0) or audio_dur), 3),
        "text": " ".join(full_text).strip(),
        "words": words,
    }
    print(json.dumps(result, ensure_ascii=False))


def _rgb_to_hex(rgb):
    r, g, b = [max(0, min(255, int(v))) for v in rgb]
    return f"#{r:02x}{g:02x}{b:02x}"


def _extract_palette(bgr_frames, k=5):
    import cv2

    if not bgr_frames:
        return ["#111318", "#ffffff", "#ffd400"]
    samples = []
    for frame in bgr_frames:
        small = cv2.resize(frame, (64, 64))
        rgb = cv2.cvtColor(small, cv2.COLOR_BGR2RGB)
        samples.append(rgb.reshape(-1, 3))
    pixels = np.vstack(samples).astype(np.float32)
    criteria = (cv2.TERM_CRITERIA_EPS + cv2.TERM_CRITERIA_MAX_ITER, 12, 1.0)
    _, labels, centers = cv2.kmeans(pixels, k, None, criteria, 3, cv2.KMEANS_PP_CENTERS)
    counts = np.bincount(labels.flatten())
    order = np.argsort(-counts)
    return [_rgb_to_hex(centers[idx]) for idx in order]


def cmd_analyze_video(video_path, out_dir):
    import cv2
    from PIL import Image
    from scenedetect import open_video, SceneManager
    from scenedetect.detectors import ContentDetector

    os.makedirs(out_dir, exist_ok=True)
    cap = cv2.VideoCapture(video_path)
    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    frame_count = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
    width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH) or 0)
    height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or 0)
    duration = frame_count / fps if fps > 0 else 0.0

    # Scene cut detection
    scenes = []
    try:
        video = open_video(video_path)
        sm = SceneManager()
        sm.add_detector(ContentDetector(threshold=27.0))
        sm.detect_scenes(video)
        scene_list = sm.get_scene_list()
        for start_t, end_t in scene_list:
            s = round(start_t.seconds, 3)
            e = round(end_t.seconds, 3)
            if e > s:
                scenes.append({"start": s, "end": e, "duration": round(e - s, 3)})
    except Exception:
        scenes = []

    if not scenes and duration > 0:
        scenes = [{"start": 0.0, "end": round(duration, 3), "duration": round(duration, 3)}]

    # Sample up to 12 frames evenly for visual metrics and contact sheet
    sample_count = min(12, max(1, frame_count))
    sampled_frames = []
    luma_vals = []
    sat_vals = []
    contrast_vals = []
    for i in range(sample_count):
        pos = int((i + 0.5) * frame_count / sample_count) if frame_count > 0 else 0
        cap.set(cv2.CAP_PROP_POS_FRAMES, pos)
        ok, frame = cap.read()
        if not ok or frame is None:
            continue
        sampled_frames.append(frame)
        hsv = cv2.cvtColor(frame, cv2.COLOR_BGR2HSV)
        v = hsv[:, :, 2].astype(np.float32)
        s = hsv[:, :, 1].astype(np.float32)
        luma_vals.append(float(np.mean(v)))
        sat_vals.append(float(np.mean(s)))
        contrast_vals.append(float(np.std(v)))
    cap.release()

    palette = _extract_palette(sampled_frames, k=5)

    # Save contact sheet
    contact_path = os.path.join(out_dir, "contact.jpg")
    if sampled_frames:
        cols = 4
        rows = (len(sampled_frames) + cols - 1) // cols
        cell_w, cell_h = 270, 480 if height >= width else 152
        sheet = Image.new("RGB", (cols * cell_w, rows * cell_h), (12, 14, 18))
        for idx, bgr in enumerate(sampled_frames):
            rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
            im = Image.fromarray(rgb)
            im.thumbnail((cell_w, cell_h))
            x = (idx % cols) * cell_w + (cell_w - im.width) // 2
            y = (idx // cols) * cell_h + (cell_h - im.height) // 2
            sheet.paste(im, (x, y))
        sheet.save(contact_path, quality=85)

    durations = [s["duration"] for s in scenes]
    avg_shot = round(sum(durations) / len(durations), 2) if durations else round(duration, 2)
    result = {
        "width": width,
        "height": height,
        "fps": round(fps, 2),
        "duration": round(duration, 3),
        "sceneCount": len(scenes),
        "cutCount": max(0, len(scenes) - 1),
        "avgShotSec": avg_shot,
        "minShotSec": round(min(durations), 2) if durations else avg_shot,
        "maxShotSec": round(max(durations), 2) if durations else avg_shot,
        "scenes": scenes[:60],
        "avgBrightness": round(sum(luma_vals) / len(luma_vals), 1) if luma_vals else 128.0,
        "avgSaturation": round(sum(sat_vals) / len(sat_vals), 1) if sat_vals else 90.0,
        "avgContrast": round(sum(contrast_vals) / len(contrast_vals), 1) if contrast_vals else 50.0,
        "palette": palette,
        "contactSheet": contact_path if os.path.exists(contact_path) else None,
    }
    print(json.dumps(result))


def cmd_analyze_image(image_path):
    import cv2
    img = cv2.imread(image_path)
    if img is None:
        print(json.dumps({"error": "Cannot read image"}))
        return
    h, w = img.shape[:2]
    hsv = cv2.cvtColor(img, cv2.COLOR_BGR2HSV)
    palette = _extract_palette([img], k=4)
    print(json.dumps({
        "width": int(w),
        "height": int(h),
        "avgBrightness": round(float(np.mean(hsv[:, :, 2])), 1),
        "avgSaturation": round(float(np.mean(hsv[:, :, 1])), 1),
        "palette": palette,
    }))


def cmd_detect_beats(wav_path):
    # Reads a mono 16kHz 16-bit PCM WAV and detects energy-flux peaks for beat-aligned cuts
    with wave.open(wav_path, "rb") as wf:
        sr = wf.getframerate()
        n = wf.getnframes()
        raw = wf.readframes(n)
    samples = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
    if wf.getnchannels() > 1:
        samples = samples.reshape(-1, wf.getnchannels()).mean(axis=1)
    hop = int(sr * 0.05)  # 50 ms windows
    if len(samples) < hop:
        print(json.dumps({"duration": len(samples) / max(1, sr), "onsets": [], "estimatedBpm": 120}))
        return
    frames = len(samples) // hop
    trimmed = samples[: frames * hop].reshape(frames, hop)
    rms = np.sqrt(np.mean(trimmed ** 2, axis=1))
    flux = np.maximum(0.0, np.diff(rms, prepend=rms[0]))
    thresh = float(np.mean(flux) + 1.15 * np.std(flux))

    onsets = []
    min_gap_sec = 0.42
    last_t = -10.0
    for i, val in enumerate(flux):
        t = i * 0.05
        if val > thresh and (t - last_t) >= min_gap_sec:
            onsets.append(round(t, 3))
            last_t = t

    bpm = 120
    if len(onsets) >= 4:
        intervals = np.diff(onsets)
        valid = intervals[(intervals >= 0.35) & (intervals <= 1.2)]
        if len(valid) > 0:
            med = float(np.median(valid))
            if med > 0:
                bpm = int(round(60.0 / med))
                while bpm < 85:
                    bpm *= 2
                while bpm > 175:
                    bpm //= 2

    print(json.dumps({
        "duration": round(len(samples) / float(sr), 3),
        "estimatedBpm": bpm,
        "onsets": onsets[:120],
    }))


def cmd_analyze_speech_envelope(wav_path, fps_str="18"):
    fps = max(8.0, min(30.0, float(fps_str or 18.0)))
    with wave.open(wav_path, "rb") as wf:
        sr = wf.getframerate()
        ch = wf.getnchannels()
        n = wf.getnframes()
        raw = wf.readframes(n)
    samples = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
    if ch > 1:
        samples = samples.reshape(-1, ch).mean(axis=1)
    hop = max(1, int(sr / fps))
    total_frames = len(samples) // hop
    if total_frames <= 0:
        print(json.dumps({"fps": fps, "dt": round(1.0 / fps, 4), "levels": []}))
        return
    trimmed = samples[: total_frames * hop].reshape(total_frames, hop)
    rms = np.sqrt(np.mean(trimmed ** 2, axis=1))
    # Normalize against active speech 92nd percentile so loud vs soft syllables map cleanly to visemes 0..3
    active = rms[rms > 0.008]
    ref = float(np.percentile(active, 92)) if len(active) > 5 else 0.12
    ref = max(0.03, ref)
    levels = []
    for i, val in enumerate(rms):
        norm = float(val) / ref
        # Add subtle deterministic syllable variation on sustained vowels
        if norm < 0.08:
            v = 0
        elif norm < 0.34:
            v = 1
        elif norm < 0.68:
            v = 2
        else:
            v = 3
        levels.append(v)
    print(json.dumps({
        "fps": fps,
        "dt": round(1.0 / fps, 4),
        "duration": round(len(samples) / float(sr), 3),
        "levels": levels,
    }))


def _draw_viseme_2x(im_1x, cx, cy, rx, ry, kind, tilt=0, keep_v0=True):
    from PIL import Image, ImageDraw
    # Work at 2x resolution for silky-smooth anti-aliased mouths on closeups!
    scale = 2
    im = im_1x.resize((im_1x.width * scale, im_1x.height * scale), Image.LANCZOS).convert("RGBA")
    cx, cy, rx, ry = cx * scale, cy * scale, rx * scale, ry * scale
    w, h = im.size
    arr = np.array(im)
    is_claude = kind.startswith("claude")

    pw, ph = rx * 2 + 24, ry * 2 + 24
    ss = 4  # 4x supersample inside mouth patch

    sample_above = arr[max(0, cy - ry - 4):max(1, cy - ry + 2), max(0, cx - 8):min(w, cx + 9)]
    sample_below = arr[min(h - 1, cy + ry):min(h, cy + ry + 6), max(0, cx - 8):min(w, cx + 9)]
    if is_claude:
        skin_rgb = (232, 130, 34)
        va = sample_above[sample_above[:, :, 3] > 200][:, :3]
        vb = sample_below[sample_below[:, :, 3] > 200][:, :3]
        if len(va) and len(vb):
            skin_rgb = tuple(np.median(np.vstack([va, vb]), axis=0).astype(int).tolist())
    else:
        skin_rgb = (188, 118, 78)
        vb = sample_below[sample_below[:, :, 3] > 200][:, :3]
        if len(vb):
            lum = vb.mean(axis=1)
            bright = vb[lum >= np.median(lum)]
            if len(bright):
                skin_rgb = tuple(np.median(bright, axis=0).astype(int).tolist())

    outputs = {}
    for v_idx in range(4):
        if v_idx == 0 and keep_v0:
            outputs[0] = im.copy()
            continue

        work = im.copy()
        work_arr = np.array(work)

        if is_claude:
            y_top = max(0, cy - int(ry * 0.8))
            y_bot = min(h - 1, cy + int(ry * 0.8))
            x_l = max(0, cx - rx - 4)
            x_r = min(w, cx + rx + 4)
            for y in range(y_top, y_bot + 1):
                t = (y - y_top) / max(1, (y_bot - y_top))
                for x in range(x_l, x_r):
                    if work_arr[y, x, 3] < 120:
                        continue
                    ct = work_arr[y_top, x, :3].astype(np.float32)
                    cb = work_arr[y_bot, x, :3].astype(np.float32)
                    work_arr[y, x, :3] = np.clip((1.0 - t) * ct + t * cb, 0, 255).astype(np.uint8)
            work = Image.fromarray(work_arr)
        else:
            m_rx = max(10, int(rx * 0.62))
            m_ry = max(8, int(ry * 0.66))
            for y in range(max(0, cy - m_ry), min(h, cy + m_ry + 1)):
                for x in range(max(0, cx - m_rx), min(w, cx + m_rx + 1)):
                    dx = (x - cx) / float(m_rx)
                    dy = (y - cy) / float(m_ry)
                    if dx * dx + dy * dy <= 1.0 and work_arr[y, x, 3] > 180:
                        if float(work_arr[y, x, :3].mean()) > 45:
                            work_arr[y, x, :3] = skin_rgb
            work = Image.fromarray(work_arr)

        if v_idx == 0:
            ov = Image.new("RGBA", (pw * ss, ph * ss), (0, 0, 0, 0))
            d = ImageDraw.Draw(ov)
            ocx, ocy = (pw * ss) // 2, (ph * ss) // 2
            mw = int(rx * 0.62 * ss)
            d.rounded_rectangle([ocx - mw, ocy - 3 * ss, ocx + mw, ocy + 1 * ss], radius=2 * ss, fill=(52, 24, 18, 225))
            ov_sm = ov.resize((pw, ph), Image.LANCZOS)
            work.alpha_composite(ov_sm, (cx - pw // 2, cy - ph // 2))
            outputs[0] = work
            continue

        ov = Image.new("RGBA", (pw * ss, ph * ss), (0, 0, 0, 0))
        d = ImageDraw.Draw(ov)
        ocx, ocy = (pw * ss) // 2, (ph * ss) // 2

        if is_claude:
            mw_map = {1: 0.60, 2: 0.68, 3: 0.64}
            mh_map = {1: 3.2, 2: 6.4, 3: 9.6}
            mw = int(rx * mw_map[v_idx] * ss)
            mh = int(mh_map[v_idx] * ss)
            # Soft ambient rim + smooth dark cavity (no harsh outline!)
            d.rounded_rectangle(
                [ocx - mw - ss, ocy - mh - ss, ocx + mw + ss, ocy + mh + ss],
                radius=min(mw, mh) + ss,
                fill=(164, 78, 18, 150),
            )
            d.rounded_rectangle(
                [ocx - mw, ocy - mh, ocx + mw, ocy + mh],
                radius=min(mw, mh),
                fill=(28, 11, 5, 250),
            )
            if v_idx >= 2:
                tw = int(mw * 0.60)
                th = max(3 * ss, int(mh * 0.44))
                rim_mask = Image.new("L", (pw * ss, ph * ss), 0)
                ImageDraw.Draw(rim_mask).rounded_rectangle([ocx - mw, ocy - mh, ocx + mw, ocy + mh], radius=min(mw, mh), fill=255)
                tongue_raw = Image.new("RGBA", (pw * ss, ph * ss), (0, 0, 0, 0))
                ImageDraw.Draw(tongue_raw).ellipse([ocx - tw, ocy + mh - th * 2 + ss, ocx + tw, ocy + mh + ss], fill=(158, 66, 36, 230))
                tongue_clipped = Image.new("RGBA", (pw * ss, ph * ss), (0, 0, 0, 0))
                tongue_clipped.paste(tongue_raw, (0, 0), rim_mask)
                ov = Image.alpha_composite(ov, tongue_clipped)
        else:
            mw_map = {1: 0.50, 2: 0.58, 3: 0.62}
            mh_map = {1: 2.8, 2: 5.4, 3: 7.8}
            mw = int(rx * mw_map[v_idx] * ss)
            mh = int(mh_map[v_idx] * ss)
            d.rounded_rectangle(
                [ocx - mw - ss, ocy - mh - ss, ocx + mw + ss, ocy + mh + ss],
                radius=min(mw, mh) + ss,
                fill=(104, 50, 36, 175),
            )
            d.rounded_rectangle(
                [ocx - mw, ocy - mh, ocx + mw, ocy + mh],
                radius=min(mw, mh),
                fill=(30, 12, 10, 248),
            )
            cav_mask = Image.new("L", (pw * ss, ph * ss), 0)
            ImageDraw.Draw(cav_mask).rounded_rectangle([ocx - mw, ocy - mh, ocx + mw, ocy + mh], radius=min(mw, mh), fill=255)
            inner = Image.new("RGBA", (pw * ss, ph * ss), (0, 0, 0, 0))
            idraw = ImageDraw.Draw(inner)
            # Subtle muted warm teeth hint (never harsh neon white)
            teeth_h = max(2 * ss, int(mh * 0.36))
            idraw.rounded_rectangle(
                [ocx - int(mw * 0.78), ocy - mh - ss, ocx + int(mw * 0.78), ocy - mh + teeth_h],
                radius=2 * ss,
                fill=(206, 188, 172, 185),
            )
            if v_idx >= 2:
                tw = int(mw * 0.62)
                th = max(3 * ss, int(mh * 0.42))
                idraw.ellipse([ocx - tw, ocy + mh - th * 2 + ss, ocx + tw, ocy + mh + ss], fill=(148, 68, 60, 225))
            inner_clipped = Image.new("RGBA", (pw * ss, ph * ss), (0, 0, 0, 0))
            inner_clipped.paste(inner, (0, 0), cav_mask)
            ov = Image.alpha_composite(ov, inner_clipped)

        if tilt:
            ov = ov.rotate(-tilt, resample=Image.BICUBIC)
        ov_sm = ov.resize((pw, ph), Image.LANCZOS)
        work.alpha_composite(ov_sm, (cx - pw // 2, cy - ph // 2))
        outputs[v_idx] = work

    return outputs


def _build_3d_laptop_prop(out_path):
    from PIL import Image, ImageDraw
    # Crisp 3D-shaded low-poly silver/dark-navy open laptop facing forward-left (to sit on right side of desk)
    w, h = 460, 320
    ss = 2
    im = Image.new("RGBA", (w * ss, h * ss), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    # Soft shadow under laptop on wooden desk
    d.polygon([(38*ss, 268*ss), (330*ss, 298*ss), (442*ss, 232*ss), (155*ss, 208*ss)], fill=(20, 12, 6, 145))
    # Screen outer lid (angled 3/4 facing left/front toward Lakshay & camera, plain right bezel edge)
    lid_pts = [(118*ss, 28*ss), (402*ss, 52*ss), (382*ss, 224*ss), (102*ss, 198*ss)]
    d.polygon(lid_pts, fill=(26, 38, 58, 255), outline=(68, 88, 118, 255))
    # Inner screen display
    scr_pts = [(130*ss, 42*ss), (388*ss, 64*ss), (370*ss, 210*ss), (114*ss, 186*ss)]
    d.polygon(scr_pts, fill=(10, 22, 42, 255))
    # Colored IDE/terminal lines on screen in matching perspective
    for idx, (y0, ln_w, col) in enumerate([
        (60, 0.45, (56, 189, 248)),
        (76, 0.72, (148, 163, 184)),
        (92, 0.56, (249, 115, 22)),
        (108, 0.80, (52, 211, 153)),
        (124, 0.64, (148, 163, 184)),
        (140, 0.74, (245, 158, 11)),
        (156, 0.50, (56, 189, 248)),
        (172, 0.68, (148, 163, 184)),
    ]):
        x_start = 136 - int(idx * 1.6)
        x_end = x_start + int(215 * ln_w)
        dy_skew = int((x_end - x_start) * 0.085)
        d.line([(x_start*ss, y0*ss), (x_end*ss, (y0 + dy_skew)*ss)], fill=col + (225,), width=5*ss)
    # Warm right-edge rim light from desk lamp
    d.line([(402*ss, 52*ss), (382*ss, 224*ss)], fill=(251, 191, 36, 150), width=4*ss)
    # Aluminum/dark-slate keyboard deck base
    base_pts = [(102*ss, 198*ss), (382*ss, 224*ss), (318*ss, 286*ss), (32*ss, 254*ss)]
    d.polygon(base_pts, fill=(44, 58, 82, 255), outline=(82, 102, 132, 255))
    # Front aluminum lip
    lip_pts = [(32*ss, 254*ss), (318*ss, 286*ss), (318*ss, 296*ss), (32*ss, 264*ss)]
    d.polygon(lip_pts, fill=(28, 38, 56, 255))
    # Dark keyboard well
    kb_pts = [(105*ss, 208*ss), (336*ss, 230*ss), (304*ss, 260*ss), (74*ss, 236*ss)]
    d.polygon(kb_pts, fill=(14, 22, 36, 255))
    im.resize((w, h), Image.LANCZOS).save(out_path)


def cmd_prepare_studio_pack(pack_dir, style_assets_dir):
    import cv2
    from PIL import Image, ImageDraw

    scenes_dir = os.path.join(style_assets_dir, "scenes")
    chars_out = os.path.join(style_assets_dir, "characters_lipsync")
    os.makedirs(scenes_dir, exist_ok=True)
    os.makedirs(chars_out, exist_ok=True)

    manifest_path = os.path.join(chars_out, "manifest.json")
    version_tag = "v11-studio3d-clean-2026-12-22"
    scene_bg_p = os.path.join(scenes_dir, "scene_bg.png")
    desk_fg_p = os.path.join(scenes_dir, "desk_fg.png")
    laptop_p = os.path.join(scenes_dir, "prop_laptop.png")

    if os.path.exists(manifest_path) and os.path.exists(scene_bg_p) and os.path.exists(desk_fg_p) and os.path.exists(laptop_p):
        try:
            existing = json.load(open(manifest_path, "r", encoding="utf-8"))
            if existing.get("version") == version_tag and len(existing.get("poses", {})) >= 14:
                all_ok = all(
                    os.path.exists(os.path.join(chars_out, f))
                    for files in existing["poses"].values()
                    for f in files
                )
                if all_ok:
                    print(json.dumps(existing))
                    return
        except Exception:
            pass

    # 1. Build spotless 3D studio background & foreground desk from approved frame
    approved_p = os.path.join(pack_dir, "six-agents-approved-frame.webp")
    im = Image.open(approved_p).convert("RGB").resize((1080, 1920), Image.LANCZOS)
    arr = np.array(im)
    rng = np.random.default_rng(42)

    top_row = np.median(arr[95:125, :, :], axis=0).astype(np.float32)
    bot_row = np.median(arr[505:525, 220:820, :], axis=(0, 1)).astype(np.float32)
    for y in range(130, 505):
        t = (y - 130) / (505 - 130)
        for x in range(0, 1080):
            if x > 915 and y > 370:
                continue
            base_c = (1 - t) * top_row[x] + t * bot_row
            arr[y, x] = np.clip(base_c + rng.normal(0, 1.1, 3), 0, 255).astype(np.uint8)
    arr[490:526, 140:430] = np.clip(bot_row + rng.normal(0, 1.1, 3), 0, 255).astype(np.uint8)
    arr[370:390, 910:965] = np.clip(bot_row + rng.normal(0, 1.1, 3), 0, 255).astype(np.uint8)

    wall_mid = np.median(arr[540:590, 230:320], axis=(0, 1)).astype(np.float32)
    for y in range(705, 915):
        for x in range(135, 368):
            if x < 210 and y < 745:
                continue
            arr[y, x] = np.clip(wall_mid + rng.normal(0, 1.1, 3), 0, 255).astype(np.uint8)

    wall_r = np.median(arr[610:645, 860:920], axis=(0, 1)).astype(np.float32)
    for y in range(680, 995):
        for x in range(835, 1078):
            r, g, b = int(arr[y, x, 0]), int(arr[y, x, 1]), int(arr[y, x, 2])
            if x > 955 and y < 765 and g > r + 8:
                continue
            if x > 975 and y > 965:
                continue
            arr[y, x] = np.clip(wall_r + rng.normal(0, 1.1, 3), 0, 255).astype(np.uint8)

    for y in range(975, 1225):
        ref_c = np.median(arr[y:y + 2, 772:786], axis=(0, 1)).astype(np.float32)
        for x in range(790, 985):
            if x > 975 and y > 1135:
                continue
            arr[y, x] = np.clip(ref_c + rng.normal(0, 1.1, 3), 0, 255).astype(np.uint8)

    # Clean orange arm pixels under monitor before inpainting
    under_mon = np.median(arr[1138:1165, 480:535], axis=(0, 1)).astype(np.float32)
    for y in range(1065, 1235):
        for x in range(340, 530):
            if 545 <= x <= 695:
                continue
            r, g, b = int(arr[y, x, 0]), int(arr[y, x, 1]), int(arr[y, x, 2])
            if r > b + 12:
                arr[y, x] = np.clip(under_mon + rng.normal(0, 1.1, 3), 0, 255).astype(np.uint8)

    bgr = cv2.cvtColor(arr, cv2.COLOR_RGB2BGR)
    gap_mask = np.zeros((1920, 1080), dtype=np.uint8)
    cv2.rectangle(gap_mask, (335, 1060), (545, 1252), 255, -1)
    cv2.rectangle(gap_mask, (785, 1200), (965, 1252), 255, -1)
    cv2.rectangle(gap_mask, (545, 1135), (695, 1230), 0, -1)
    bgr = cv2.inpaint(bgr, gap_mask, 12, cv2.INPAINT_TELEA)

    jeans_mask = np.zeros((1920, 1080), dtype=np.uint8)
    cv2.rectangle(jeans_mask, (135, 1225), (465, 1262), 255, -1)
    kb_poly = np.array([[215, 1248], [490, 1228], [628, 1245], [628, 1280], [215, 1280]], dtype=np.int32)
    cv2.fillPoly(jeans_mask, [kb_poly], 0)
    bgr = cv2.inpaint(bgr, jeans_mask, 10, cv2.INPAINT_TELEA)

    pil_bg = Image.fromarray(cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB))
    d2 = ImageDraw.Draw(pil_bg)
    d2.polygon([(82, 892), (210, 882), (332, 898), (344, 1015), (338, 1242), (62, 1242), (58, 1015)], fill=(17, 29, 49), outline=(38, 56, 84))
    d2.polygon([(108, 886), (298, 888), (290, 968), (116, 968)], fill=(22, 37, 60))
    d2.line([(60, 1015), (82, 894), (210, 884)], fill=(75, 96, 125), width=3)

    d2.rounded_rectangle([358, 650, 846, 1136], radius=14, fill=(14, 21, 34), outline=(36, 52, 74), width=4)
    d2.rounded_rectangle([372, 664, 832, 1118], radius=8, fill=(11, 22, 42))
    pane_titles = [
        ("LEAD", (239, 108, 66)), ("FRONTEND", (245, 158, 11)), ("DESIGNER", (234, 179, 8)),
        ("QA", (56, 189, 248)), ("PM", (52, 211, 153)), ("BACKEND", (168, 85, 247)),
    ]
    pw, ph, gap, ox0, oy0 = 142, 212, 10, 382, 676
    for idx, (title, dot_col) in enumerate(pane_titles):
        col, row = idx % 3, idx // 3
        px, py = ox0 + col * (pw + gap), oy0 + row * (ph + gap)
        d2.rounded_rectangle([px, py, px + pw, py + ph], radius=6, fill=(14, 28, 52), outline=(36, 62, 102), width=2)
        d2.ellipse([px + 10, py + 11, px + 18, py + 19], fill=dot_col)
        d2.text((px + 24, py + 9), title, fill=(195, 216, 242))
        for li, (lw, lc) in enumerate(zip([0.68, 0.84, 0.52, 0.78, 0.62, 0.88, 0.45, 0.72, 0.58], [(72, 108, 156), (56, 189, 248), (112, 138, 174), (52, 211, 153), (245, 158, 11), (90, 122, 165), (72, 108, 156), (148, 163, 184), (56, 189, 248)])):
            ly = py + 34 + li * 16
            d2.rounded_rectangle([px + 12, ly, px + 12 + int((pw - 28) * lw), ly + 5], radius=2, fill=lc)

    fg_arr = np.zeros((1920, 1080, 4), dtype=np.uint8)
    fg_arr[:, :, :3] = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
    alpha = np.zeros((1920, 1080), dtype=np.uint8)
    desk_poly = np.array([[0, 1255], [1080, 1222], [1080, 1920], [0, 1920]], dtype=np.int32)
    cv2.fillPoly(alpha, [desk_poly], 255)
    cv2.rectangle(alpha, (10, 1192), (132, 1265), 255, -1)
    cv2.fillPoly(alpha, [kb_poly], 255)
    cv2.rectangle(alpha, (990, 1185), (1080, 1245), 255, -1)
    alpha = cv2.GaussianBlur(alpha, (3, 3), 0)
    fg_arr[:, :, 3] = alpha
    pil_fg = Image.fromarray(fg_arr)

    pil_bg.save(scene_bg_p)
    pil_fg.save(desk_fg_p)
    _build_3d_laptop_prop(laptop_p)

    # 2. Extract high-res full-body sprites & smooth 2x visemes from character-sheet-v1.webp
    sh_arr = np.array(Image.open(os.path.join(pack_dir, "character-sheet-v1.webp")).convert("RGB"))

    def extract_clean(box, dist_thresh=20):
        crop = sh_arr[box[1]:box[3], box[0]:box[2]].copy()
        bg_samples = np.vstack([crop[0, :, :], crop[-1, :, :], crop[:, 0, :], crop[:, -1, :]])
        bg_col = np.median(bg_samples, axis=0).astype(np.float32)
        dist = np.linalg.norm(crop.astype(np.float32) - bg_col, axis=2)
        edge_bg = (dist < dist_thresh).astype(np.uint8) * 255
        _, labels = cv2.connectedComponents(edge_bg)
        border_labels = set(labels[0, :]) | set(labels[-1, :]) | set(labels[:, 0]) | set(labels[:, -1])
        border_labels.discard(0)
        fg = (~np.isin(labels, list(border_labels))).astype(np.uint8)
        n_fg, fg_labels, stats, _ = cv2.connectedComponentsWithStats(fg)
        if n_fg > 1:
            areas = stats[1:, cv2.CC_STAT_AREA]
            max_a = areas.max()
            keep_ids = [i + 1 for i, a in enumerate(areas) if a >= max_a * 0.08]
            fg = np.isin(fg_labels, keep_ids).astype(np.uint8)
        alpha_sp = cv2.GaussianBlur((fg * 255).astype(np.uint8), (3, 3), 0)
        im_sp = Image.fromarray(np.dstack([crop, alpha_sp]))
        bbox = im_sp.getbbox()
        return im_sp.crop(bbox) if bbox else im_sp

    def mount_head(body_im, head_box, cut_ratio, target_y_neck):
        head_im = extract_clean(head_box, dist_thresh=22)
        h_arr = np.array(head_im)
        cut_y = int(head_im.height * cut_ratio)
        h_arr[cut_y:, :, 3] = 0
        for r in range(max(0, cut_y - 8), cut_y):
            t = (cut_y - r) / 8.0
            h_arr[r, :, 3] = (h_arr[r, :, 3].astype(np.float32) * t).astype(np.uint8)
        head_cut = Image.fromarray(h_arr[:cut_y, :])
        out = body_im.copy()
        o_arr = np.array(out)
        o_arr[:target_y_neck, :, 3] = 0
        out = Image.fromarray(o_arr)
        hx = (out.width - head_cut.width) // 2
        hy = max(0, target_y_neck - head_cut.height + 12)
        out.alpha_composite(head_cut, (max(0, hx), hy))
        bbox = out.getbbox()
        return out.crop(bbox) if bbox else out

    lak_front = extract_clean((55, 140, 295, 880), 18)
    lak_side  = extract_clean((352, 145, 515, 880), 18)
    lak_3q    = extract_clean((572, 145, 825, 880), 15)
    cla_front = extract_clean((935, 150, 1205, 865), 14)
    cla_side  = extract_clean((1218, 150, 1405, 865), 16)
    cla_3q    = extract_clean((1418, 155, 1792, 865), 16)

    pose_defs = [
        ("lakshay-front",      lak_front,                                               118, 155, 14, 9,  "lakshay", 0, True),
        ("lakshay-side",       lak_side,                                                20,  154, 8,  7,  "lakshay", 0, True),
        ("lakshay-3q",         lak_3q,                                                  154, 146, 13, 9,  "lakshay", 0, True),
        ("lakshay-normal",     mount_head(lak_front, (22, 945, 228, 1220), 0.83, 198),  118, 170, 14, 9,  "lakshay", 0, True),
        ("lakshay-frustrated", mount_head(lak_front, (235, 945, 438, 1220), 0.83, 198), 118, 170, 14, 9,  "lakshay", 0, True),
        ("lakshay-surprised",  mount_head(lak_front, (442, 945, 632, 1220), 0.83, 198), 118, 167, 14, 10, "lakshay", 0, True),
        ("lakshay-defeated",   mount_head(lak_front, (638, 945, 838, 1220), 0.84, 205), 127, 179, 13, 8,  "lakshay", 6, True),
        ("claude-front",       cla_front,                                               128, 176, 14, 8,  "claude",  0, True),
        ("claude-side",        cla_side,                                                14,  198, 9,  7,  "claude",  0, True),
        ("claude-3q",          cla_3q,                                                  166, 184, 14, 8,  "claude",  0, True),
        ("claude-deadpan",     mount_head(cla_front, (925, 955, 1122, 1235), 0.76, 205), 105, 161, 14, 8, "claude",  0, True),
        ("claude-brow",        mount_head(cla_front, (1126, 955, 1338, 1235), 0.76, 205), 106, 159, 14, 8, "claude", 0, True),
        ("claude-blink",       mount_head(cla_front, (1345, 955, 1555, 1235), 0.76, 205), 105, 162, 14, 8, "claude", 0, True),
        ("claude-smug",        mount_head(cla_front, (1562, 955, 1765, 1235), 0.76, 205), 106, 160, 14, 8, "claude", 8, True),
    ]

    poses = {}
    for stem, base_im, cx, cy, rx, ry, kind, tilt, keep_v0 in pose_defs:
        im_2x = base_im.resize((base_im.width * 2, base_im.height * 2), Image.LANCZOS).convert("RGBA")
        out_name = f"{stem}_v0.png"
        im_2x.save(os.path.join(chars_out, out_name))
        poses[stem] = [out_name]

    manifest = {
        "version": version_tag,
        "scenes": {
            "bg": "scenes/scene_bg.png",
            "deskFg": "scenes/desk_fg.png",
            "laptop": "scenes/prop_laptop.png",
        },
        "poses": poses,
    }
    with open(manifest_path, "w", encoding="utf-8") as f:
        json.dump(manifest, f, indent=2)
    print(json.dumps(manifest))


if __name__ == "__main__":
    if len(sys.argv) < 3:
        print(json.dumps({"error": "Usage: media_helper.py <cmd> <args...>"}))
        sys.exit(1)
    cmd = sys.argv[1]
    if cmd == "transcribe":
        cmd_transcribe(sys.argv[2], sys.argv[3] if len(sys.argv) > 3 else "english")
    elif cmd == "analyze_video":
        cmd_analyze_video(sys.argv[2], sys.argv[3])
    elif cmd == "analyze_image":
        cmd_analyze_image(sys.argv[2])
    elif cmd == "detect_beats":
        cmd_detect_beats(sys.argv[2])
    elif cmd == "analyze_speech_envelope":
        cmd_analyze_speech_envelope(sys.argv[2], sys.argv[3] if len(sys.argv) > 3 else "18")
    elif cmd == "prepare_studio_pack":
        cmd_prepare_studio_pack(sys.argv[2], sys.argv[3])
    else:
        print(json.dumps({"error": f"Unknown command: {cmd}"}))
        sys.exit(1)
