# Video Course Generator

動画講座の、台本・スライド・生成ツールをまとめたリポジトリ。

台本（テキスト）と Marp スライドから、レッスン単位の MP4 を1コマンドで生成する。

```bash
cd video-generator
npm install && npx playwright install chromium
npm run course -- 003_kiro
```

詳細は [`video-generator/README.md`](video-generator/README.md) を参照。

---

## フォルダ構成

```
.
├── courses/          コース定義（レッスン一覧の正）
│   ├── 001_cicd.yaml
│   ├── 002_dlt.yaml
│   └── 003_kiro.yaml
├── scripts/          台本
│   ├── 001_cicd/  002_dlt/  003_kiro/
│   ├── generate_slide_audio.py   VOICEVOX で台本 → ページ単位 WAV
│   └── legacy/       コース直書きの旧スクリプト（保守しない）
├── slides/           Marp スライド（.md が正、.html は生成物）
├── audio/            生成音声（WAV は .gitignore、JSON のみ追跡）
├── video-generator/  生成ツール一式
└── recording/        収録関連
```

WAV・HTML・MP4 は `.gitignore` の対象。
すべて台本とスライドから再生成できるため、リポジトリには入れない。

---

## コース一覧

| ID | コース | レッスン | 状態 |
| --- | --- | --- | --- |
| `003_kiro` | Kiro 完全オートパイロット入門 | 13 | 動画生成済み（30.2分）。未公開 |
| `001_cicd` | AWS CI/CD パイプライン構築 | 37 | 台本・スライドのみ。音声と動画が未生成 |
| `002_dlt` | AWS Distributed Load Testing | 13 | 台本・スライドのみ。音声と動画が未生成 |

有料コースの目安は 30分以上かつ5レクチャー以上。
`003_kiro` はこれを満たしている。

---

## 必要なもの

| | 用途 | 備考 |
| --- | --- | --- |
| Node.js | 生成ツール本体 | |
| ffmpeg | WAV 結合、動画と音声の結合 | PATH か `FFMPEG_PATH` |
| Marp CLI | スライド `.md` → `.html` | 無ければ npx で解決 |
| VOICEVOX | 音声合成 | `localhost:50021` に常駐 |
| Python + requests | VOICEVOX 呼び出し | `PYTHON_PATH` か `.venv` |

VOICEVOX はローカル常駐が前提のため、**音声生成だけはこの PC でしか実行できない**。
コード整備や、音声が生成済みのコースの再レンダリングは、この制約を受けない。


## 解説動画モード（explainer テーマ・総集編）

既存の `npm run course -- <id>` はそのまま動く。解説動画向けは、同じパイプラインにテーマ・字幕・連結を足したもの。サンプルは `courses/999_sample.yaml`。

### テーマの使い方
- スライド先頭の front matter に `theme: explainer` と `header: カテゴリ名`（上部のバッジになる）を書く。テーマ本体は `slides/theme/explainer.css`（1920x1080、紺グラデ背景、白カード、右下に立ち絵、下に字幕枠）。
- 見出し（`# `）が上部の大見出し、本文が白カードの中身になる。使える部品: `<div class="keypoint">要点</div>`（`warn` / `ng` も可）、`<div class="cols">` で2段組、`<div class="diagram"><svg>…</svg></div>` で図解、表紙は `<!-- _class: title -->`。
- 立ち絵は `assets/character.png`（透過 PNG）に置く。無ければ余白が空くだけで崩れない。
- コース YAML に `subtitle: true` と書くと、台本の各ページが、対応するスライドの下部（字幕枠）に自動で入る。字幕は4行までが目安（超えると切れる）。

### 新しいコマンド
- `npm run course -- <id> --dry-run` : VOICEVOX なしで検証（文字数から長さを見積もった無音を使う）。出力は `audio/_dryrun/` と `output/<id>_dryrun/` に分かれ、本番の音声を上書きしない。
- `npm run course -- <id> --speed 1.2 --padding 0.3 --force` : 話速とスライド間の余白（秒）を指定。環境変数 `COURSE_SPEED` / `COURSE_PADDING`、YAML の `voice.speedScale` / `silenceDuration` でも指定できる（優先順: CLI > 環境変数 > YAML）。`generate_slide_audio.py` 単体は `--speed` と、環境変数 `VOICEVOX_SPEED_SCALE`（既定 1.2）。音声は生成済みだとスキップされるので、速度を変えたら `--force`。
- `npm run concat -- <id> [--only 1-1,1-2]` : 全レッスンの MP4 を無劣化（`-c copy`）で `video-generator/output/<id>_full.mp4` に連結し、概要欄用に `output/<id>_chapters.txt`（`00:00 レッスン題名`）を出す。`npm run course -- <id> --concat` なら生成の最後に続けて実行。先頭は 00:00 から始まる。チャプターの条件（3つ以上、各10秒以上）を満たさないときは、実行時に注意を出す。

### 台本の書き方（解説動画向け）
- 台本のページは `---` の行で区切り、スライドの枚数と必ず一致させる（不一致は音声生成前に止まる）。
- 台本の全文が字幕になるので、1ページは100文字前後までにする。`#` `**` `- ` などの記号は使わない（読み上げと字幕に出る）。
- 読みにくい語（英字・略語）は、読み仮名にして書く（例: エスキューエル）。字幕にも読み仮名で出る点に注意。

### 音声エンジンの切り替え（AivisSpeech など）
- コース YAML の `host` に接続先、`speakerId` に声（スタイル）の ID を書く。VOICEVOX は `http://localhost:50021`、AivisSpeech は `http://127.0.0.1:10101`。ID は `python -c "import requests; [print(s['id'], sp['name'], s['name']) for sp in requests.get('http://127.0.0.1:10101/speakers').json() for s in sp['styles']]"` で調べる。
- サンプル `999_sample` は、AivisSpeech の「ほのか」（ACML 1.0）を使う。**公開する動画の概要欄などに、制作者が求めるクレジット「声は x.com/dopoiro のAI」を入れること。** 商用利用の条件は、使うモデルごとに AivisHub のモデルページで確認する。
- 音声エンジンを起動していない環境では、`--dry-run` で検証する。

### ブラウザで生成・確認する（UI）
- `video-generator` で `npm.cmd run ui` → http://127.0.0.1:3939 を開く（`UI_PORT` でポート変更可）。
- コースを選び、「生成」（`--force --concat`）または「dry-run」を押す。ログは自動で流れ、完了すると総集編が再生できる。
- 「コマを書き出す」で、指定秒数おきの画像を一覧表示（字幕の切れ・余白の確認用）。画像をクリックすると拡大し、動画がその時刻に移る。チャプターも同じ画面に出る。
- 画面の上から順に、1. 音声エンジンの状態確認と起動（AivisSpeech。場所は環境変数 `AIVIS_ENGINE` で変更可）、2. 生成、3. 確認、4. 公開（コミット → push → PR 作成）まで行える。
- 公開の操作は、押すたびに確認ダイアログが出る。main への直接コミット・push、force push はできない。新規ファイル（`??`）は、初期状態では選択されない。
- 127.0.0.1 のみで待ち受ける。Host の検査と、更新系リクエストの独自ヘッダ必須で、他サイトからの操作を防ぐ。同時に動かせる生成は1つ。
