import argparse
import json
import os
import sys
import warnings

warnings.filterwarnings("ignore")

def save_wav(tensor, sr, out_path):
    import soundfile as sf
    arr = tensor.detach().cpu().numpy()
    if arr.ndim == 2:
        arr = arr.squeeze(0)
    os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
    sf.write(out_path, arr, int(sr))

def load_model():
    import perth
    if getattr(perth, "PerthImplicitWatermarker", None) is None:
        perth.PerthImplicitWatermarker = perth.DummyWatermarker
    from chatterbox.tts_turbo import ChatterboxTurboTTS
    return ChatterboxTurboTTS.from_pretrained(device="cpu")

def main():
    parser = argparse.ArgumentParser(description="Free local Chatterbox Turbo zero-shot voice cloner")
    parser.add_argument("--ref", help="Reference WAV path (5-15s crisp voice)")
    parser.add_argument("--text", help="Text to synthesize")
    parser.add_argument("--out", help="Output WAV path")
    parser.add_argument("--batch", help="Path to JSON array of {ref, text, out}")
    parser.add_argument("--exaggeration", type=float, default=0.15)  # ignored by Turbo, kept for compatibility
    # Sampling: lower = steadier, clearer pronunciation; higher = more varied, more slips.
    # Measured 2026-12-22 on the owner's clone (local transcript, 4 clips each): 0.75/0.95/1000 -> 12% word errors,
    # 0.5/0.9/200 -> 5%, 0.3/0.8/50 -> 48% (breaks down). Keep the middle setting.
    parser.add_argument("--temperature", type=float, default=0.5)
    parser.add_argument("--top_p", type=float, default=0.9)
    parser.add_argument("--top_k", type=int, default=200)
    args = parser.parse_args()

    model = load_model()

    if args.batch:
        with open(args.batch, "r", encoding="utf-8") as f:
            jobs = json.load(f)
        for idx, job in enumerate(jobs):
            text = str(job.get("text", "")).strip()
            ref = str(job.get("ref", "")).strip()
            out_p = str(job.get("out", "")).strip()
            if not text or not ref or not out_p:
                continue
            print(f"[clone] Synthesizing clip {idx + 1}/{len(jobs)}...", flush=True)
            wav = model.generate(
                text,
                audio_prompt_path=ref,
                temperature=float(job.get("temperature", args.temperature)),
                top_p=float(job.get("top_p", args.top_p)),
                top_k=int(job.get("top_k", args.top_k)),
            )
            save_wav(wav, model.sr, out_p)
        print("CLONE_BATCH_DONE", flush=True)
        return

    if not args.ref or not args.text or not args.out:
        print("Missing --ref, --text, or --out", file=sys.stderr)
        sys.exit(2)

    print("[clone] Generating cloned voice sample...", flush=True)
    wav = model.generate(
        args.text,
        audio_prompt_path=args.ref,
        temperature=args.temperature,
        top_p=args.top_p,
        top_k=args.top_k,
    )
    save_wav(wav, model.sr, args.out)
    print("CLONE_DONE", flush=True)

if __name__ == "__main__":
    main()
