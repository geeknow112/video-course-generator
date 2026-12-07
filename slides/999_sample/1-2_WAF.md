---
marp: true
theme: explainer
header: セキュリティ
paginate: false
---

<!-- _class: title -->

# WAFとは

Webアプリを守る、専用の門番

---

# WAFの置き場所

<div class="diagram">
<svg viewBox="0 0 900 220" xmlns="http://www.w3.org/2000/svg" font-family="sans-serif">
  <defs><marker id="a" markerWidth="12" markerHeight="12" refX="10" refY="6" orient="auto"><path d="M0,0 L12,6 L0,12 z" fill="#fff"/></marker></defs>
  <rect x="10" y="40" width="210" height="110" rx="18" fill="#1e293b" stroke="#94a3b8" stroke-width="4"/>
  <text x="115" y="108" font-size="36" font-weight="800" text-anchor="middle" fill="#fff">利用者</text>
  <rect x="345" y="20" width="210" height="150" rx="18" fill="#7c2d12" stroke="#fde047" stroke-width="6"/>
  <text x="450" y="112" font-size="54" font-weight="900" text-anchor="middle" fill="#fde047">WAF</text>
  <rect x="680" y="40" width="210" height="110" rx="18" fill="#0c4a6e" stroke="#38bdf8" stroke-width="4"/>
  <text x="785" y="108" font-size="25" font-weight="800" text-anchor="middle" fill="#fff">Webサーバー</text>
  <line x1="220" y1="95" x2="338" y2="95" stroke="#fff" stroke-width="6" marker-end="url(#a)"/>
  <line x1="555" y1="95" x2="673" y2="95" stroke="#fff" stroke-width="6" marker-end="url(#a)"/>
  <text x="450" y="205" font-size="28" font-weight="700" text-anchor="middle" fill="#cbd5e1">中身を見て、怪しいものを止める</text>
</svg>
</div>

---

# WAFが止める攻撃

<div class="keypoint">アプリの穴を狙う通信を、手前で止める</div>

- **SQLインジェクション**：データベースを不正に操作する
- **クロスサイトスクリプティング**：偽のスクリプトを実行させる
- 通常のファイアウォールでは見えない、通信の中身を検査する

---

# まとめ

<div class="keypoint">WAFは、Webアプリ専用の門番</div>

- Webサーバーの手前に置く
- 修正が間に合わない脆弱性の、時間かせぎにもなる
