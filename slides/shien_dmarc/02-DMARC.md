---
marp: true
theme: explainer
header: メール認証
paginate: false
---

<!-- _class: title -->

# 正規のメールが届かない

SPF・DKIMは、別々の理由で壊れる

---

# SPF：送信元IPを確認する

<div class="diagram">
<svg viewBox="0 0 900 300" xmlns="http://www.w3.org/2000/svg" font-family="sans-serif">
  <defs><marker id="a" markerWidth="12" markerHeight="12" refX="10" refY="6" orient="auto"><path d="M0,0 L12,6 L0,12 z" fill="#fff"/></marker></defs>
  <rect x="10" y="20" width="240" height="200" rx="18" fill="#1e293b" stroke="#94a3b8" stroke-width="4"/>
  <text x="130.0" y="68" font-size="32" font-weight="800" text-anchor="middle" fill="#fff">送信サーバ</text>
  <text x="130.0" y="112" font-size="21" font-weight="700" text-anchor="middle" fill="#cbd5e1">このIPアドレスから</text>
  <text x="130.0" y="142" font-size="21" font-weight="700" text-anchor="middle" fill="#cbd5e1">メールを送る</text>
  <line x1="255" y1="120" x2="322" y2="120" stroke="#fff" stroke-width="5" marker-end="url(#a)"/>
  <rect x="330" y="20" width="240" height="200" rx="18" fill="#7c2d12" stroke="#fde047" stroke-width="4"/>
  <text x="450.0" y="68" font-size="32" font-weight="800" text-anchor="middle" fill="#fff">受信サーバ</text>
  <text x="450.0" y="112" font-size="21" font-weight="700" text-anchor="middle" fill="#cbd5e1">送信許可リストに</text>
  <text x="450.0" y="142" font-size="21" font-weight="700" text-anchor="middle" fill="#cbd5e1">含まれるかを確認</text>
  <line x1="575" y1="120" x2="642" y2="120" stroke="#fff" stroke-width="5" marker-end="url(#a)"/>
  <rect x="650" y="20" width="240" height="200" rx="18" fill="#0c4a6e" stroke="#38bdf8" stroke-width="4"/>
  <text x="770.0" y="68" font-size="32" font-weight="800" text-anchor="middle" fill="#fff">DNS</text>
  <text x="770.0" y="112" font-size="21" font-weight="700" text-anchor="middle" fill="#cbd5e1">送信許可リストを</text>
  <text x="770.0" y="142" font-size="21" font-weight="700" text-anchor="middle" fill="#cbd5e1">TXTレコードで公開</text>
  <text x="450" y="275" font-size="28" font-weight="800" text-anchor="middle" fill="#fde047">確認するのは、エンベロープFrom（通信の送信元のドメイン）</text>
</svg>
</div>

---

# SPFの弱点：転送で失敗する

<div class="diagram">
<svg viewBox="0 0 900 300" xmlns="http://www.w3.org/2000/svg" font-family="sans-serif">
  <defs><marker id="a" markerWidth="12" markerHeight="12" refX="10" refY="6" orient="auto"><path d="M0,0 L12,6 L0,12 z" fill="#fff"/></marker></defs>
  <rect x="10" y="20" width="240" height="200" rx="18" fill="#1e293b" stroke="#94a3b8" stroke-width="4"/>
  <text x="130.0" y="68" font-size="32" font-weight="800" text-anchor="middle" fill="#fff">送信元</text>
  <text x="130.0" y="112" font-size="21" font-weight="700" text-anchor="middle" fill="#cbd5e1">エンベロープFromは</text>
  <text x="130.0" y="142" font-size="21" font-weight="700" text-anchor="middle" fill="#cbd5e1">送信元のドメイン</text>
  <line x1="255" y1="120" x2="322" y2="120" stroke="#fff" stroke-width="5" marker-end="url(#a)"/>
  <rect x="330" y="20" width="240" height="200" rx="18" fill="#7c2d12" stroke="#fde047" stroke-width="4"/>
  <text x="450.0" y="68" font-size="32" font-weight="800" text-anchor="middle" fill="#fff">転送</text>
  <text x="450.0" y="112" font-size="21" font-weight="700" text-anchor="middle" fill="#cbd5e1">エンベロープFromが</text>
  <text x="450.0" y="142" font-size="21" font-weight="700" text-anchor="middle" fill="#cbd5e1">転送元のものに変わる</text>
  <line x1="575" y1="120" x2="642" y2="120" stroke="#fff" stroke-width="5" marker-end="url(#a)"/>
  <rect x="650" y="20" width="240" height="200" rx="18" fill="#450a0a" stroke="#ef4444" stroke-width="4"/>
  <text x="770.0" y="68" font-size="32" font-weight="800" text-anchor="middle" fill="#fff">受信サーバ</text>
  <text x="770.0" y="112" font-size="21" font-weight="700" text-anchor="middle" fill="#cbd5e1">SPFの確認が</text>
  <text x="770.0" y="142" font-size="21" font-weight="700" text-anchor="middle" fill="#cbd5e1">失敗することがある</text>
  <text x="450" y="275" font-size="28" font-weight="800" text-anchor="middle" fill="#fde047">メーリングリスト経由の配信は、この転送にあたる</text>
</svg>
</div>

---

# DKIM：電子署名を検証する

<div class="diagram">
<svg viewBox="0 0 900 300" xmlns="http://www.w3.org/2000/svg" font-family="sans-serif">
  <defs><marker id="a" markerWidth="12" markerHeight="12" refX="10" refY="6" orient="auto"><path d="M0,0 L12,6 L0,12 z" fill="#fff"/></marker></defs>
  <rect x="10" y="20" width="240" height="200" rx="18" fill="#1e293b" stroke="#94a3b8" stroke-width="4"/>
  <text x="130.0" y="68" font-size="32" font-weight="800" text-anchor="middle" fill="#fff">送信側</text>
  <text x="130.0" y="112" font-size="21" font-weight="700" text-anchor="middle" fill="#cbd5e1">本文とヘッダーの</text>
  <text x="130.0" y="142" font-size="21" font-weight="700" text-anchor="middle" fill="#cbd5e1">一部に署名を付ける</text>
  <line x1="255" y1="120" x2="322" y2="120" stroke="#fff" stroke-width="5" marker-end="url(#a)"/>
  <rect x="330" y="20" width="240" height="200" rx="18" fill="#0c4a6e" stroke="#38bdf8" stroke-width="4"/>
  <text x="450.0" y="68" font-size="32" font-weight="800" text-anchor="middle" fill="#fff">DNS</text>
  <text x="450.0" y="112" font-size="21" font-weight="700" text-anchor="middle" fill="#cbd5e1">公開鍵を置く</text>
  <text x="450.0" y="142" font-size="21" font-weight="700" text-anchor="middle" fill="#cbd5e1">セレクタ._domainkey.</text>
  <text x="450.0" y="172" font-size="21" font-weight="700" text-anchor="middle" fill="#cbd5e1">ドメイン のTXT</text>
  <line x1="575" y1="120" x2="642" y2="120" stroke="#fff" stroke-width="5" marker-end="url(#a)"/>
  <rect x="650" y="20" width="240" height="200" rx="18" fill="#7c2d12" stroke="#fde047" stroke-width="4"/>
  <text x="770.0" y="68" font-size="32" font-weight="800" text-anchor="middle" fill="#fff">受信側</text>
  <text x="770.0" y="112" font-size="21" font-weight="700" text-anchor="middle" fill="#cbd5e1">公開鍵で</text>
  <text x="770.0" y="142" font-size="21" font-weight="700" text-anchor="middle" fill="#cbd5e1">署名を検証する</text>
  <text x="450" y="275" font-size="28" font-weight="800" text-anchor="middle" fill="#fde047">確認するのは、ヘッダーFrom（画面に出るFrom）のドメイン</text>
</svg>
</div>

---

# DKIMの弱点：件名の書き換え

<div class="diagram">
<svg viewBox="0 0 900 300" xmlns="http://www.w3.org/2000/svg" font-family="sans-serif">
  <defs><marker id="a" markerWidth="12" markerHeight="12" refX="10" refY="6" orient="auto"><path d="M0,0 L12,6 L0,12 z" fill="#fff"/></marker></defs>
  <rect x="10" y="20" width="240" height="200" rx="18" fill="#1e293b" stroke="#94a3b8" stroke-width="4"/>
  <text x="130.0" y="68" font-size="32" font-weight="800" text-anchor="middle" fill="#fff">署名</text>
  <text x="130.0" y="112" font-size="21" font-weight="700" text-anchor="middle" fill="#cbd5e1">署名対象ヘッダーに</text>
  <text x="130.0" y="142" font-size="21" font-weight="700" text-anchor="middle" fill="#cbd5e1">Subjectを含める</text>
  <line x1="255" y1="120" x2="322" y2="120" stroke="#fff" stroke-width="5" marker-end="url(#a)"/>
  <rect x="330" y="20" width="240" height="200" rx="18" fill="#7c2d12" stroke="#fde047" stroke-width="4"/>
  <text x="450.0" y="68" font-size="32" font-weight="800" text-anchor="middle" fill="#fff">中継</text>
  <text x="450.0" y="112" font-size="21" font-weight="700" text-anchor="middle" fill="#cbd5e1">件名に</text>
  <text x="450.0" y="142" font-size="21" font-weight="700" text-anchor="middle" fill="#cbd5e1">通し番号を付け足す</text>
  <line x1="575" y1="120" x2="642" y2="120" stroke="#fff" stroke-width="5" marker-end="url(#a)"/>
  <rect x="650" y="20" width="240" height="200" rx="18" fill="#450a0a" stroke="#ef4444" stroke-width="4"/>
  <text x="770.0" y="68" font-size="32" font-weight="800" text-anchor="middle" fill="#fff">検証</text>
  <text x="770.0" y="112" font-size="21" font-weight="700" text-anchor="middle" fill="#cbd5e1">値が変わっていて</text>
  <text x="770.0" y="142" font-size="21" font-weight="700" text-anchor="middle" fill="#cbd5e1">検証が失敗する</text>
  <text x="450" y="275" font-size="28" font-weight="800" text-anchor="middle" fill="#fde047">SPFとは、まったく別の理由で壊れる</text>
</svg>
</div>

---

# DMARC：Fromの一致を見る

<div class="keypoint">SPF・DKIMが確認したドメインと、ヘッダーFromの一致を見る</div>

- **アライメント**：SPFかDKIMのどちらかで一致すれば合格
- **ポリシー**：何もしない／迷惑メール扱い／拒否

---

# 過去問：令和6年度秋期 午後 問2

<div class="keypoint">ドメイン名の変更時、2つが同時に失敗して不達になる</div>

| | 失敗の原因 | 対策 |
|---|---|---|
| **SPF** | 転送でエンベロープFromが変わる | 送信元IPアドレスを追加する |
| **DKIM** | 件名の通し番号でヘッダーが変わる | hタグの設定を見直す |

---

# まとめ

<div class="keypoint">どのFromを見ているかの違いが、不整合の正体</div>

- **SPF**：エンベロープFrom
- **DKIM・DMARC**：ヘッダーFrom
- ドメイン変更時は、新ドメインにも同じ設定をする
