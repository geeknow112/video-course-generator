#!/usr/bin/env python3
"""
スライド単位音声生成スクリプト

台本を---で分割し、各スライドページごとにWAVファイルを生成
"""

import argparse
import json
import os
import sys
import time
import wave
from pathlib import Path

# Windows の既定の文字コード（cp932）では、台本の目印「▶」を表示できず、落ちる。出力は UTF-8 に固定する
for _stream in (sys.stdout, sys.stderr):
    try:
        _stream.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

try:
    import requests
except ImportError:  # --dummy（ドライラン）では不要
    requests = None

# VOICEVOX設定（--host / --speaker、または環境変数で上書きできる）
VOICEVOX_HOST = os.environ.get("VOICEVOX_HOST", "http://localhost:50021")
SPEAKER_ID = 2  # 四国めたん ノーマル

# 音声パラメータの既定値（2026-08-30 社長決定）。
# 比較試聴（audio/_quality_test_v2/）の結果、中庸案（center）を採用。
# 狙いは「速く・平坦に」読み上げること（ゆっくり霊夢寄りのテンポ）。
# prePhonemeLength/postPhonemeLength は center 音源の再現に必要な値
# （社長からの指示文には明記されていないが、比較試聴で聴いていた音源はこの値で
#  生成されている。詳細は audio/_quality_test_v2/README.md 参照）。
# speedScale は環境変数 VOICEVOX_SPEED_SCALE でも上書きできる（CLIの --speed が優先）。
# 既定 1.2 は講座動画向け。解説動画向けは 1.15〜1.2 を想定（コースYAMLの voice.speedScale でも指定可）。
DEFAULT_SPEED_SCALE = float(os.environ.get("VOICEVOX_SPEED_SCALE", "1.2"))
DEFAULT_INTONATION_SCALE = 0.7
DEFAULT_PITCH_SCALE = 0.03
DEFAULT_PAUSE_LENGTH_SCALE = 0.8
DEFAULT_PRE_PHONEME_LENGTH = 0.05
DEFAULT_POST_PHONEME_LENGTH = 0.05

# 音声合成パラメータの上書き値。
# --speed 等のCLI引数は上記の確定値をデフォルトに持つため、未指定でも
# 常にこの確定値が synthesis に渡る（audio_query の生の既定値には戻らない）。
# volumeScale だけは今回の決定に含まれないため、未指定（None）なら
# audio_query の既定値（1.0）のまま渡す。
QUERY_OVERRIDES = {
    "speedScale": None,
    "pitchScale": None,
    "intonationScale": None,
    "volumeScale": None,
    "pauseLengthScale": None,
    "prePhonemeLength": None,
    "postPhonemeLength": None,
}


# ドライラン用ダミー音声。VOICEVOX が無い環境で、パイプライン全体を検証するためのもの。
DUMMY = False
CLARITY = False
CLARITY_LEVEL = 1
DUMMY_CHARS_PER_SEC = 7.0  # 通常速度で1秒に読む文字数の目安
DUMMY_RATE = 24000         # VOICEVOX の出力と同じサンプリングレート


def dummy_speech(text: str, output_path: Path) -> float:
    """文字数と speedScale から長さを見積もり、無音の WAV を作る（実際の読み上げ時間の近似）。"""
    speed = QUERY_OVERRIDES.get("speedScale") or 1.0
    duration = max(1.0, len(text) / (DUMMY_CHARS_PER_SEC * speed) + 0.3)
    with wave.open(str(output_path), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(DUMMY_RATE)
        w.writeframes(b"\x00\x00" * int(DUMMY_RATE * duration))
    return duration


# Windows 標準の音声合成（SAPI / System.Speech）。--engine winsapi で使う。Windows 専用。
ENGINE = "voicevox"
WIN_VOICE = None  # 声の名前（部分一致）。未指定なら、入っている日本語の声の最初のもの


def winsapi_speech(text: str, output_path: Path) -> float:
    """Windows 標準の音声で読み上げ、WAV に保存する（PowerShell の System.Speech を使う）。"""
    import math
    import subprocess
    import tempfile

    speed = QUERY_OVERRIDES.get("speedScale") or 1.0
    rate = max(-10, min(10, round(math.log(speed) / math.log(1.1))))  # SAPI の Rate は -10〜10
    with tempfile.TemporaryDirectory() as tmp:
        text_file = Path(tmp) / "t.txt"
        text_file.write_text(text, encoding="utf-8")
        script = (
            "$ErrorActionPreference='Stop';"
            "Add-Type -AssemblyName System.Speech;"
            "$s=New-Object System.Speech.Synthesis.SpeechSynthesizer;"
            "$vs=@($s.GetInstalledVoices() | Where-Object {$_.VoiceInfo.Culture.Name -eq 'ja-JP'});"
            "if($env:WIN_VOICE){$vs=@($vs | Where-Object {$_.VoiceInfo.Name -like ('*'+$env:WIN_VOICE+'*')})};"
            "if($vs.Count -eq 0){throw '日本語の声が見つかりません（--list-voices で確認）'};"
            "$s.SelectVoice($vs[0].VoiceInfo.Name);"
            f"$s.Rate={rate};"
            "$s.SetOutputToWaveFile($env:OUT_WAV);"
            "$t=[System.IO.File]::ReadAllText($env:IN_TXT,[System.Text.Encoding]::UTF8);"
            "$s.Speak($t);$s.Dispose()"
        )
        env = dict(os.environ, OUT_WAV=str(output_path), IN_TXT=str(text_file), WIN_VOICE=WIN_VOICE or "")
        r = subprocess.run(["powershell", "-NoProfile", "-Command", script], env=env, capture_output=True)
        if r.returncode != 0:
            raise RuntimeError((r.stderr or r.stdout).decode("utf-8", errors="replace").strip())
    with wave.open(str(output_path), "rb") as w:
        return w.getnframes() / float(w.getframerate())


def edge_speech(text: str, output_path: Path) -> float:
    """Edge の高品質な声（ja-JP-NanamiNeural など）で読み上げ、WAV に保存する。
    edge-tts（pip install edge-tts）を使う。インターネット接続が必要。"""
    import asyncio
    import subprocess
    import tempfile

    try:
        import edge_tts
    except ImportError:
        raise RuntimeError("edge-tts が必要です: pip install edge-tts")

    speed = QUERY_OVERRIDES.get("speedScale") or 1.0
    rate = f"{round((speed - 1.0) * 100):+d}%"
    voice = WIN_VOICE or "ja-JP-NanamiNeural"
    ffmpeg = os.environ.get("FFMPEG_PATH") or "ffmpeg"
    with tempfile.TemporaryDirectory() as tmp:
        mp3 = Path(tmp) / "t.mp3"
        asyncio.run(edge_tts.Communicate(text, voice, rate=rate).save(str(mp3)))
        # edge-tts の元音声は 24kHz・低ビットレートの MP3 で、こもって聞こえやすい。
        # 低音を少し削り、こもりの帯域（約 300Hz）を抑え、子音の帯域（約 3.5kHz）と高域を持ち上げて明瞭にする。
        # 環境変数 EDGE_CLARITY=0 で無効（そのまま変換）。
        clarity = os.environ.get("EDGE_CLARITY", "1") != "0"
        chain = ("highpass=f=80,equalizer=f=300:t=q:w=1:g=-2,equalizer=f=3500:t=q:w=1:g=3,"
                 "treble=g=3:f=6000,loudnorm=I=-16:TP=-1.5:LRA=11")
        cmd = [ffmpeg, "-y", "-loglevel", "error", "-i", str(mp3)]
        if clarity:
            cmd += ["-af", chain]
        subprocess.run(cmd + ["-ar", "24000", "-ac", "1", str(output_path)], check=True)
    with wave.open(str(output_path), "rb") as w:
        return w.getnframes() / float(w.getframerate())


def list_winsapi_voices() -> None:
    import subprocess

    script = (
        "Add-Type -AssemblyName System.Speech;"
        "(New-Object System.Speech.Synthesis.SpeechSynthesizer).GetInstalledVoices() | "
        "ForEach-Object {$_.VoiceInfo.Name + ' (' + $_.VoiceInfo.Culture.Name + ')'}"
    )
    subprocess.run(["powershell", "-NoProfile", "-Command", script])


def text_to_speech(text: str, output_path: Path) -> float:
    """テキストを音声に変換してWAVファイルを保存"""
    if DUMMY:
        return dummy_speech(text, output_path)
    if ENGINE == "winsapi":
        return winsapi_speech(text, output_path)
    if ENGINE == "edge":
        return edge_speech(text, output_path)
    if requests is None:
        raise RuntimeError("requests が必要です（pip install requests）。VOICEVOXなしで検証するなら --dummy")
    return voicevox_speech(text, output_path)


SENTENCE_GAP_SEC = 0.18  # 文と文の間に入れる無音（秒）


REVEAL_MARK = "▶"  # 台本の目印。ここで、スライドの箇条書きを1つ出す（読み上げない・字幕に出さない）


def split_sentences(text: str) -> list:
    """台本1ページを、読み上げの単位に分ける。改行と「。」と、目印「▶」で区切る。
    返り値は {"text": 読み上げる文, "reveal": その頭で箇条書きを出すか} の並び。"""
    import re
    out = []
    for line in text.splitlines():
        pieces = line.split(REVEAL_MARK)
        for pi, piece in enumerate(pieces):
            first = True
            for part in re.findall(r"[^。]+。?", piece):
                part = part.strip()
                if not part:
                    continue
                out.append({"text": part, "reveal": pi > 0 and first})
                first = False
    return out


def speak_page(text: str, output_path: Path):
    """1ページを、文ごとに合成してつなぐ。各文の開始時刻（ページ先頭からの秒）も返す。
    文の開始時刻が分かると、スライドの動きを、読み上げの位置に合わせられる。"""
    sentences = split_sentences(text)
    if len(sentences) <= 1:
        one = sentences[0] if sentences else {"text": text.replace(REVEAL_MARK, "").strip(), "reveal": False}
        return text_to_speech(one["text"], output_path), [{"start": 0.0, "text": one["text"], "reveal": one["reveal"]}]

    parts = []
    for i, sent in enumerate(sentences):
        part = output_path.with_suffix(f".s{i}.wav")
        text_to_speech(sent["text"], part)
        parts.append(part)
    try:
        with wave.open(str(parts[0]), "rb") as w0:
            params = w0.getparams()
        def gap_bytes(seconds):
            return bytes(int(params.framerate * seconds) * params.sampwidth * params.nchannels)
        starts = []
        t = 0.0
        with wave.open(str(output_path), "wb") as out:
            out.setparams(params)
            for i, part in enumerate(parts):
                with wave.open(str(part), "rb") as w:
                    if w.getframerate() != params.framerate or w.getnchannels() != params.nchannels:
                        raise RuntimeError("文ごとの音声の形式がそろっていません")
                    data = w.readframes(w.getnframes())
                    dur = w.getnframes() / float(w.getframerate())
                starts.append({"start": round(t, 3), "text": sentences[i]["text"], "reveal": sentences[i]["reveal"]})
                out.writeframes(data)
                t += dur
                if i + 1 < len(parts):
                    # 文の途中の目印（「、」の後ろ）で切れたときは、間をほとんど空けない
                    pause = SENTENCE_GAP_SEC if sentences[i]["text"].endswith("。") else 0.05
                    out.writeframes(gap_bytes(pause))
                    t += pause
    finally:
        for part in parts:
            if part.exists():
                part.unlink()
    with wave.open(str(output_path), "rb") as w:
        return w.getnframes() / float(w.getframerate()), starts


def apply_clarity(path: Path) -> None:
    """ffmpeg で音をクリアにする（低域カット・こもり帯域を抑制・子音帯域と高域を持ち上げ・音量を揃える）。"""
    import subprocess

    ffmpeg = os.environ.get("FFMPEG_PATH") or "ffmpeg"
    levels = {
        1: "highpass=f=70,equalizer=f=250:t=q:w=1:g=-2,equalizer=f=3500:t=q:w=1:g=2.5,treble=g=2:f=7000",
        2: "highpass=f=90,equalizer=f=200:t=q:w=1:g=-3,equalizer=f=400:t=q:w=1.2:g=-3,equalizer=f=3000:t=q:w=1:g=4,"
           "equalizer=f=5000:t=q:w=1:g=3,treble=g=4:f=7000",
        3: "highpass=f=110,equalizer=f=200:t=q:w=1:g=-4,equalizer=f=450:t=q:w=1.2:g=-4,equalizer=f=3000:t=q:w=1:g=5,"
           "equalizer=f=5000:t=q:w=1:g=4,treble=g=6:f=6500,acompressor=threshold=-20dB:ratio=2.5:attack=5:release=80",
    }
    chain = levels.get(CLARITY_LEVEL, levels[1]) + ",loudnorm=I=-16:TP=-1.5:LRA=11"
    tmp = path.with_suffix(".clarity.wav")
    subprocess.run([ffmpeg, "-y", "-loglevel", "error", "-i", str(path), "-af", chain, "-ac", "1", str(tmp)], check=True)
    tmp.replace(path)


def voicevox_speech(text: str, output_path: Path) -> float:
    # 音声合成用クエリを作成
    query_response = requests.post(
        f"{VOICEVOX_HOST}/audio_query",
        params={"text": text, "speaker": SPEAKER_ID}
    )
    query_response.raise_for_status()
    query = query_response.json()

    # 明示的に指定されたパラメータだけ上書きする（未指定はaudio_queryの既定値のまま）
    for key, value in QUERY_OVERRIDES.items():
        if value is not None:
            query[key] = value

    # 音声合成
    synthesis_response = requests.post(
        f"{VOICEVOX_HOST}/synthesis",
        params={"speaker": SPEAKER_ID},
        json=query
    )
    synthesis_response.raise_for_status()
    
    # WAVファイルを保存
    with open(output_path, "wb") as f:
        f.write(synthesis_response.content)
    if CLARITY:
        apply_clarity(output_path)

    # 音声の長さを取得
    with wave.open(str(output_path), "rb") as wav_file:
        frames = wav_file.getnframes()
        rate = wav_file.getframerate()
        duration = frames / float(rate)
    
    return duration


def parse_script(script_path: Path) -> list:
    """台本ファイルをパースしてスライドごとのテキストリストを返す"""
    with open(script_path, "r", encoding="utf-8") as f:
        content = f.read()
    
    # ---で区切る（改行を含む）
    import re
    sections = re.split(r'\r?\n---\r?\n', content)
    
    # 空のセクションを除去し、前後の空白をトリム
    sections = [s.strip() for s in sections if s.strip()]
    
    return sections


def generate_slide_audio(script_path: Path, output_dir: Path, lecture_id: str):
    """スライドごとの音声を生成"""
    
    print(f"=== {lecture_id} 音声生成 ===")
    print(f"台本: {script_path}")
    print(f"出力先: {output_dir}")
    
    # 台本をパース
    sections = parse_script(script_path)
    print(f"スライド数: {len(sections)}ページ")
    print()
    
    # 出力ディレクトリを作成
    lecture_dir = output_dir / lecture_id
    lecture_dir.mkdir(parents=True, exist_ok=True)
    
    # メタデータファイル（1ファイルに統合）
    meta_path = lecture_dir / f"{lecture_id}.json"
    existing_meta = None
    if meta_path.exists():
        with open(meta_path, "r", encoding="utf-8") as f:
            existing_meta = json.load(f)
    
    results = []
    
    for i, text in enumerate(sections):
        page_num = i + 1
        page_id = f"{lecture_id}_page{page_num:02d}"
        wav_path = lecture_dir / f"{page_id}.wav"
        
        # 既に生成済みならスキップ
        if wav_path.exists() and existing_meta:
            page_meta = next((p for p in existing_meta.get("pages", []) if p["page"] == page_num), None)
            # 台本の文章が変わっていたら作り直す（声と画面のずれを防ぐ）。
            # 文の開始時刻（sentences）が無い旧形式も作り直す。text が無い古い形式は従来どおり再利用
            if page_meta and page_meta.get("text", text) == text and all("reveal" in x for x in page_meta.get("sentences", [{}])) and "sentences" in page_meta:
                print(f"  [スキップ] ページ{page_num} (既存: {page_meta['duration']:.1f}秒)")
                results.append({
                    "page": page_num,
                    "wav": str(wav_path),
                    "duration": page_meta["duration"],
                    "text": text,
                    "sentences": page_meta["sentences"]
                })
                continue
        
        preview = text[:40].replace('\n', ' ').replace(REVEAL_MARK, '')
        print(f"  [生成中] ページ{page_num}: {preview}...")
        
        try:
            duration, sentence_list = speak_page(text, wav_path)

            print(f"           完了 ({duration:.1f}秒)")
            results.append({
                "page": page_num,
                "wav": str(wav_path),
                "duration": duration,
                "text": text,
                "sentences": sentence_list
            })
            
            # API制限対策
            time.sleep(0.1)
            
        except Exception as e:
            print(f"           エラー: {e}")
            return None
    
    # レクチャー全体のメタデータを1ファイルに保存
    total_duration = sum(r["duration"] for r in results)
    lecture_meta = {
        "lecture_id": lecture_id,
        "total_pages": len(sections),
        "total_duration": total_duration,
        "pages": results
    }
    
    with open(meta_path, "w", encoding="utf-8") as f:
        json.dump(lecture_meta, f, ensure_ascii=False, indent=2)
    
    print()
    print(f"完了: {len(results)}ページ, 合計{total_duration:.1f}秒")
    
    return lecture_meta


def main():
    # コース定義から渡された値でグローバル設定を上書きするため先に宣言する
    global SPEAKER_ID, VOICEVOX_HOST, DUMMY, ENGINE, WIN_VOICE, CLARITY, CLARITY_LEVEL

    parser = argparse.ArgumentParser(description="スライド単位音声生成")
    parser.add_argument("--list-voices", action="store_true", help="Windows に入っている声の一覧を出して終了")
    parser.add_argument("--engine", choices=["voicevox", "winsapi", "edge"], default="voicevox",
                        help="音声エンジン。winsapi は Windows 標準（Windows 専用）、edge は Edge の高品質な声（edge-tts が必要）")
    parser.add_argument("--voice", default=None, help="声の名前。winsapi は部分一致（例: Haruka）、edge は正式名（例: ja-JP-NanamiNeural）")
    parser.add_argument("--script", help="台本ファイルのパス")
    parser.add_argument("--output-dir", help="出力ディレクトリ")
    parser.add_argument("--lecture-id", help="レクチャーID（例: 3-1）")
    parser.add_argument("--speaker", type=int, default=SPEAKER_ID,
                        help=f"VOICEVOXの話者ID（既定: {SPEAKER_ID} 四国めたん ノーマル）")
    parser.add_argument("--host", default=VOICEVOX_HOST,
                        help=f"VOICEVOXのホスト（既定: {VOICEVOX_HOST}）")
    # 音声パラメータ。既定値は2026-08-30社長決定のcenter案（DEFAULT_*定数）。
    # 個別に変えたいときだけCLI引数で上書きする。
    parser.add_argument("--speed", type=float, default=DEFAULT_SPEED_SCALE,
                        help=f"speedScale（既定: {DEFAULT_SPEED_SCALE}）")
    parser.add_argument("--pitch", type=float, default=DEFAULT_PITCH_SCALE,
                        help=f"pitchScale（既定: {DEFAULT_PITCH_SCALE}）")
    parser.add_argument("--intonation", type=float, default=DEFAULT_INTONATION_SCALE,
                        help=f"intonationScale（既定: {DEFAULT_INTONATION_SCALE}）")
    parser.add_argument("--volume", type=float, default=None,
                        help="volumeScaleを上書き（既定はaudio_queryの1.0のまま。今回の決定に含まれない）")
    parser.add_argument("--pause-scale", type=float, default=DEFAULT_PAUSE_LENGTH_SCALE,
                        help=f"pauseLengthScale（既定: {DEFAULT_PAUSE_LENGTH_SCALE}）")
    parser.add_argument("--pre-phoneme-length", type=float, default=DEFAULT_PRE_PHONEME_LENGTH,
                        help=f"prePhonemeLength（既定: {DEFAULT_PRE_PHONEME_LENGTH}）")
    parser.add_argument("--post-phoneme-length", type=float, default=DEFAULT_POST_PHONEME_LENGTH,
                        help=f"postPhonemeLength（既定: {DEFAULT_POST_PHONEME_LENGTH}）")

    parser.add_argument("--clarity", action="store_true",
                        help="ffmpegで音をクリアにする後処理をかける（VOICEVOX/AivisSpeech用）")
    parser.add_argument("--clarity-level", type=int, choices=[1, 2, 3], default=1,
                        help="--clarity の強さ（1=弱 2=中 3=強。既定1）")
    parser.add_argument("--dummy", action="store_true",
                        help="VOICEVOXを使わず、文字数から見積もった長さの無音WAVを作る（ドライラン用）")

    args = parser.parse_args()
    DUMMY = args.dummy
    CLARITY_LEVEL = args.clarity_level
    CLARITY = args.clarity or os.environ.get("VOICE_CLARITY") == "1"
    ENGINE = args.engine
    WIN_VOICE = args.voice
    if args.list_voices:
        list_winsapi_voices()
        return
    if not (args.script and args.output_dir and args.lecture_id):
        parser.error("--script, --output-dir, --lecture-id は必須です")

    SPEAKER_ID = args.speaker
    VOICEVOX_HOST = args.host

    QUERY_OVERRIDES["speedScale"] = args.speed
    QUERY_OVERRIDES["pitchScale"] = args.pitch
    QUERY_OVERRIDES["intonationScale"] = args.intonation
    QUERY_OVERRIDES["volumeScale"] = args.volume
    QUERY_OVERRIDES["pauseLengthScale"] = args.pause_scale
    QUERY_OVERRIDES["prePhonemeLength"] = args.pre_phoneme_length
    QUERY_OVERRIDES["postPhonemeLength"] = args.post_phoneme_length

    script_path = Path(args.script)
    output_dir = Path(args.output_dir)
    
    if not script_path.exists():
        print(f"エラー: 台本ファイルが見つかりません: {script_path}")
        sys.exit(1)
    
    result = generate_slide_audio(script_path, output_dir, args.lecture_id)
    
    if result:
        print(json.dumps(result, ensure_ascii=False))
    else:
        sys.exit(1)


if __name__ == "__main__":
    main()
