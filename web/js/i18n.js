// SPDX-License-Identifier: MIT
// English and Japanese for the install page and the manual. t(key, {name: value}) fills in {name}; the texts are
// HTML (ours, never the pad's or the user's).
const TEXTS = {
  en: {
    // ------------------------------------------------------------------ install page
    title: "Pocket Pad FM-1",
    tagline: "Firmware for the M-VAVE SMC-PAD Pocket and the Donner Starrypad Mini: the pad plays an FM-1 over a USB cable.",
    steps: "<ol><li>Plug the pad into this computer with a USB cable that carries data. Unplug it from the FM-1.</li>" +
      "<li>Close other tabs and music software that use the pad.</li><li>Press <b>Install</b>. Chrome asks to use MIDI devices: allow it.</li>" +
      "<li>Keep the pad plugged in until this page says it is done (about half a minute).</li></ol>",
    install: "Install {v}",
    installAgain: "Install {v} again",
    version: "Pocket Pad FM-1 {v}, built {built}",
    loading: "Loading the firmware…",
    ready: "",
    looking: "Looking for the pad…",
    noMidi: "The browser refused access to MIDI devices. Allow MIDI (with SysEx) in this site's settings, then reload the page.",
    factory: "This pad still has its factory firmware. The first install takes a few more steps: a backup of the pad, then the open bootloader. " +
      "<a href=\"../index.html\">Open the first-install page</a>. <b>Save that backup and keep it: the factory firmware can be put back later only from a backup.</b> " +
      "After that, updates happen here.",
    none: "No pad found. Check that it is switched on, plugged into this computer (not the FM-1), and that the cable carries data. " +
      "If its pads stay dark, it is waiting in update mode: use the <a href=\"../index.html\">flash page</a>.",
    old: "This pad runs a Pocket Pad FM-1 from before updates over MIDI. Update it once on the <a href=\"../index.html\">flash page</a>; after that, this page does it.",
    current: "This pad already runs Pocket Pad FM-1 {v}. Press the button again to install it again.",
    newer: "This pad runs Pocket Pad FM-1 {v}, newer than {ours}. Press the button again to install {ours} anyway.",
    sending: "Sending Pocket Pad FM-1 {v} (the pad has {from})… {pct}%",
    restarting: "Everything arrived and checked. The pad now copies the firmware and restarts. <b>Do not unplug it.</b>",
    notBack: "The pad has not come back. Wait a few seconds and press the button to check. If its pads stay dark, it is waiting in update mode: " +
      "use the <a href=\"../index.html\">flash page</a> to put the firmware back.",
    odd: "The pad came back with {v}, not the new firmware. Try again.",
    done: "Done: the pad runs Pocket Pad FM-1 {v}.",
    failed: "Nothing was changed on the pad: {why}",
    noFiles: "The firmware did not load. Reload the page.",
    browser: "This browser has no Web MIDI. Open this page in Chrome or Edge on a computer.",
    https: "Open this page over https: the browser blocks MIDI otherwise.",
    r0: "The pad refused it.", r2: "The firmware is too big for the pad.", r3: "The pad could not erase its flash.",
    r4: "The pad could not write to its flash.", r5: "A piece did not read back as it was sent.", r6: "A piece went missing.",
    r7: "The firmware did not arrive whole.", r8: "That file is not a firmware the pad can start.", r9: "The pad had no update going.",
    rold: "This pad's firmware cannot be updated over MIDI.", rprotocol: "This pad's updater is of another version.",
    moreTitle: "More",
    more: "<ul><li><a href=\"../manual/index.html\">Manual</a>: playing, presets, the pad colours, the FM-1.</li>" +
      "<li><a href=\"../presets.html\">Presets</a>: MIDI channel, notes, velocity, aftertouch, colours and screen savers, edited in this browser.</li>" +
      "<li><a href=\"../index.html\">Back up and flash</a>: the first install, a backup, or a pad waiting in update mode.</li></ul>",
    stockTitle: "Back to the factory firmware",
    stock: "<p>Pocket Pad FM-1 1.2.0 and later put the factory firmware back from a backup the <a href=\"../index.html\">flash page</a> " +
      "saved before the first install (a .zip). Update the pad above first if it runs an older version.</p>" +
      "<p><b>A backup is needed:</b> the factory firmware cannot be downloaded anywhere. This pad's own backup is best, but another pad's " +
      "works as well if it is of the same model, because the pad's own calibration and Bluetooth data are never written. The M-VAVE and " +
      "the Donner firmware keep that data in different places, so the Pocket refuses the other model's backup.</p>" +
      "<p>It takes about a minute. Near the end the Pocket restarts by itself and its installer works for about 15 seconds with the " +
      "pads dark: leave it switched on. Twice in that time, for a fraction of a second, losing power would leave a pad that only " +
      "extra hardware can repair. The Pocket's battery keeps it going if the cable comes out.</p>",
    rsChoose: "Choose the backup…",
    rsNoFile: "No backup chosen yet.",
    rsAgree: "I will leave the Pocket switched on until it is done.",
    rsRisk: "I do this at my own risk: Pocket Pad FM-1 and its authors take no responsibility for errors, damaged pads, lost backups or any other mishap.",
    rsButton: "Put the factory firmware back",
    rsChecking: "Checking the backup…",
    rsPicked: "{name}: a backup of {v}, and it checks out.",
    rsLooking: "Looking for the Pocket…",
    rsNone: "No Pocket running Pocket Pad FM-1 found. Plug it in and switch it on.",
    rsAlready: "This Pocket already runs its factory firmware.",
    rsSending: "Sending the factory firmware… {pct}%",
    rsInstalling: "The Pocket restarted, and its installer is putting the factory firmware back. Leave it switched on and plugged in…",
    rsVerifying: "The factory firmware is back. Reading it back to compare it with the backup… {pct}%",
    rsDone: "Done: the Pocket runs its factory firmware, and the firmware in its flash is the backup's, byte for byte. " +
      "To install Pocket Pad FM-1 again, use the <a href=\"../index.html\">flash page</a>.",
    rsDiffer: "The factory firmware runs, but {n} sectors of its flash differ from the backup. Keep the backup, and please report it: " +
      "<a href=\"https://github.com/substatica/pocket-pad-fm1/issues\">issues</a>.",
    rsNotBack: "The factory firmware has not answered for a minute. Leave the Pocket plugged in and switched on for another minute, then " +
      "switch it off and on: it should start the factory firmware. If its pads stay dark, please report it: <a href=\"https://github.com/substatica/pocket-pad-fm1/issues\">issues</a>.",
    rsFailed: "Not done: {why}",
    rsNoInstaller: "The restore installer did not load. Reload the page.",
    rs0: "The pad refused it.", rs2: "A part has the wrong size.", rs3: "The pad could not erase its flash.", rs4: "The pad could not write to its flash.",
    rs5: "A piece did not read back as it was sent.", rs6: "A piece went missing.", rs7: "A part did not arrive whole.",
    rs8: "The backup's firmware does not pass its own checks.", rs9: "The pad had nothing going.",
    rs10: "The firmware on this pad is too big to leave room for this.", rs11: "The backup's firmware is not laid out as the factory firmware is.",
    rs12: "The installer is not the one this firmware knows: reload the page.",
    rs13: "The pad could not keep a copy of its bootloader. Nothing was changed.",
    rs14: "The handover did not read back, and was undone: the pad is as it was.",
    rs15: "The handover did not read back, nor did undoing it. Leave the Pocket switched on and plugged in, and press the button again.",
    rsOld: "This Pocket's firmware cannot do this yet: install Pocket Pad FM-1 {v} with the button above first.",
    rs16: "This backup is of the other model: its factory firmware keeps the pad's data (Bluetooth, calibration) elsewhere than this Pocket has it. Choose a backup of this model.",
    rsZip: "This is not a ZIP file.", rsZipBad: "The ZIP file is damaged.", rsZipPacked: "The ZIP file is packed in a way this page cannot read.",
    rsNotBackup: "This is not a backup of a pad's factory firmware. Choose the .zip the flash page saved before the first install.",
    rsAfterInstall: "This backup was made after the first install: it has no factory firmware in it.",
    rsInfo: "Its info.json cannot be read.", rsDamaged: "The backup does not match the checksums it was saved with: the file is damaged.",
    rsChecks: "The backup's factory firmware does not pass its own checks.",
    rsLayout: "The backup's flash is not laid out as the pads this page knows.", rsMixed: "The backup's raw.bin and view.bin are not the same flash.",
    rsPkg: "The restore installer is too big for its place.",
    buyTitle: "Get a pad",
    buy: "<ul><li>M-VAVE SMC-PAD Pocket: <a href=\"https://referrals.substatica.com/?sku=pocket-pad\" target=\"_blank\" rel=\"sponsored noopener\">Amazon</a>, <a href=\"https://referrals.substatica.com/?sku=ali-express-pocket-pad\" target=\"_blank\" rel=\"sponsored noopener\">AliExpress</a></li>" +
      "<li>Donner Starrypad Mini: <a href=\"https://referrals.substatica.com/?sku=starrypad-mini\" target=\"_blank\" rel=\"sponsored noopener\">Amazon</a></li></ul>" +
      "<p class=\"small\">Referral links: a purchase through them supports this project, at no extra cost to you.</p>",
    footer: "Unofficial: not made or endorsed by M-VAVE or Donner. The bootloader is from " +
      "<a href=\"https://github.com/DRCRecoveryData/open-smc-pad-pocket\">open-smc-pad-pocket</a> (MIT). Source: <a href=\"https://github.com/substatica/pocket-pad-fm1\">github.com/substatica/pocket-pad-fm1</a> (MIT).",
    rescue: "If something goes wrong: with Pocket Pad FM-1 1.3.0 or later on the pad, <a href=\"https://github.com/substatica/m-pad-flasher/releases\">M-Pad-Flasher</a> (Windows, macOS, Linux) backs up and restores the pad's whole flash over the USB cable, and puts the factory firmware back from the backup the flash page saved. If the firmware does not start at all, hold the two end pads of the bottom row while switching the pad on, and flash it again from the flash page.",
    disclaimer: "No warranty: Pocket Pad FM-1 is provided as is. Its authors take no responsibility for errors, damaged or unusable pads, lost backups or any other mishap; installing, backing up and restoring are at your own risk.",
    // ------------------------------------------------------------------ manual
    manual: "Manual",
    mIntro: "Pocket Pad FM-1 makes the pad a USB host: plug it into an FM-1 with a USB cable and the pads play it. Plugged into a computer, it is an ordinary USB MIDI pad.",
    mPlayTitle: "Playing",
    mPlay: "<p>The pad starts as a USB MIDI device. While no computer is using it, it checks every 2 seconds for a USB device. If one is there, the pad becomes its host; " +
      "unplug it and the pad is a device again. An FM-1 needs nothing special: its firmware only has to take MIDI notes over USB.</p>" +
      "<p>Plug the pad into the FM-1's USB port, switch both on, and play.</p>",
    mColoursTitle: "Pad colours",
    mColours: "<table><tr><td>The preset's colour</td><td>Connected to a computer or an FM-1: the pads play. The current preset's pad in the top row is brighter.</td></tr>" +
      "<tr><td>The same, dimmer</td><td>Nothing is attached.</td></tr>" +
      "<tr><td><span class=\"pad\" style=\"background:#ffa51e\"></span>Blinking amber</td><td>A device was found and is being set up.</td></tr>" +
      "<tr><td><span class=\"pad\" style=\"background:#e8321f\"></span>Blinking red</td><td>The device does not answer. The pad tries again every 3 seconds.</td></tr>" +
      "<tr><td><span class=\"pad\" style=\"background:#9a45e6\"></span>Blinking purple</td><td>The device has no MIDI input.</td></tr>" +
      "<tr><td>Filling up white</td><td>A firmware update is arriving.</td></tr></table>",
    mPresetsTitle: "Presets",
    mPresets: "<p>Four presets: a MIDI channel, a note for each pad, a velocity range and aftertouch (off, per pad or channel). " +
      "As made: notes 36–51 on channels 1, 2, 3 and 4.</p><ul>" +
      "<li><b>At power-on:</b> hold pad 13, 14, 15 or 16 (the top row) while switching on. Unplug the cable first: the switch does not cut USB power. The choice is remembered.</li>" +
      "<li><b>While playing</b> (off as made): in the <a href=\"../presets.html\">preset editor</a>, choose a menu pad of its own (it plays no note), or two pads held together. " +
      "The top row lights up: tap pad 13–16 for preset 1–4. Any other pad, or 5 seconds, cancels.</li>" +
      "<li><b>In the browser:</b> the <a href=\"../presets.html\">preset editor</a> edits the presets, the colours (a palette for each FM-1 colour, or your own) and the screen saver.</li></ul>" +
      "<p>Flashing and updating leave the presets alone.</p>",
    mIntroTitle: "Intro",
    mIntroAnim: "At power-on the pads play a short animation in the palette's colours, then their own lights fade in. Sweep as made; in the preset editor choose Count-in, Level meter, Drum hit, Arpeggio or none. A hit ends it at once and plays its note.",
    mSaverTitle: "Screen saver",
    mSaver: "Off as made. In the preset editor, choose one (Breathe, Waves, Cycle, Fire, Rain, Sparkle, Ripples, Plasma, Comet or a mix) and when it starts, 15 seconds to 30 minutes after the last hit. A hit ends it and plays.",
    mFm1Title: "FM-1 firmwares",
    mFm1: "Any FM-1 firmware that takes MIDI notes over USB is played. A firmware can do more (read the presets, light the pads its own way, switch presets): " +
      "<a href=\"https://github.com/substatica/pocket-pad-fm1/blob/main/docs/FM1.md\">docs/FM1.md</a> describes it. Notes the FM-1 sends back light the pads. " +
      "<a href=\"https://substatica.github.io/felucca-pad/\">felucca-pad</a>, a version of the Felucca firmware for the FM-1, does all of it: the pads play the selected track and pick the drum lane on the step grid.",
    mRescueTitle: "If the pad does not start",
    mRescue: "Hold the two end pads of the bottom row while switching on. The pad waits in update mode, with dark pads: the <a href=\"../index.html\">flash page</a> puts the firmware back.",
    mFactoryTitle: "Back to the factory firmware",
    mFactory: "From 1.2.0, the <a href=\"../install/index.html\">install page</a>'s last card puts the factory firmware back, from a backup the flash page saved before the first install: this pad's, or another pad's of the same model. Without a backup, the pad cannot go back to its factory firmware. It takes about a minute; leave the pad switched on until the page says it is done.",
    navInstall: "Install",
    navFlash: "Back up and flash",
    navPresets: "Presets",
  },
  ja: {
    title: "Pocket Pad FM-1",
    tagline: "M-VAVE SMC-PAD Pocket と Donner Starrypad Mini 用のファームウェア：USB ケーブル1本でパッドから FM-1 を演奏できます。",
    steps: "<ol><li>データ通信に対応した USB ケーブルで、パッドをこのコンピュータにつなぎます。FM-1 からは外してください。</li>" +
      "<li>パッドを使っているほかのタブや音楽ソフトを閉じます。</li><li><b>インストール</b>を押します。Chrome が MIDI デバイスの使用を求めたら許可してください。</li>" +
      "<li>完了と表示されるまで（30秒ほど）パッドを抜かないでください。</li></ol>",
    install: "{v} をインストール",
    installAgain: "{v} を再インストール",
    version: "Pocket Pad FM-1 {v}（ビルド {built}）",
    loading: "ファームウェアを読み込んでいます…",
    ready: "",
    looking: "パッドを探しています…",
    noMidi: "ブラウザが MIDI デバイスへのアクセスを拒否しました。このサイトの設定で MIDI（SysEx を含む）を許可し、ページを再読み込みしてください。",
    factory: "このパッドは工場出荷時のファームウェアのままです。初回のインストールには、パッドのバックアップとオープンブートローダーの書き込みが必要です。" +
      "<a href=\"../index.html\">初回インストールのページ</a>を開いてください。<b>そのバックアップは必ず保存して保管してください。工場出荷時のファームウェアにはバックアップからしか戻せません。</b>" +
      "その後のアップデートはこのページでできます。",
    none: "パッドが見つかりません。電源が入っているか、FM-1 ではなくこのコンピュータにつながっているか、ケーブルがデータ通信に対応しているか確認してください。" +
      "パッドが消灯したままなら、アップデートモードで待機しています。<a href=\"../index.html\">書き込みページ</a>を使ってください。",
    old: "このパッドの Pocket Pad FM-1 は MIDI でのアップデートに対応する前の版です。一度だけ<a href=\"../index.html\">書き込みページ</a>で更新してください。以後はこのページで更新できます。",
    current: "このパッドはすでに Pocket Pad FM-1 {v} です。もう一度ボタンを押すと再インストールします。",
    newer: "このパッドは {ours} より新しい Pocket Pad FM-1 {v} です。それでも {ours} を入れる場合は、もう一度ボタンを押してください。",
    sending: "Pocket Pad FM-1 {v} を送信中（現在は {from}）… {pct}%",
    restarting: "すべて届き、確認できました。パッドがファームウェアをコピーして再起動します。<b>抜かないでください。</b>",
    notBack: "パッドが戻ってきません。数秒待ってからボタンを押して確認してください。消灯したままなら、アップデートモードで待機しています。" +
      "<a href=\"../index.html\">書き込みページ</a>でファームウェアを書き戻してください。",
    odd: "パッドは新しいファームウェアではなく {v} で起動しました。もう一度お試しください。",
    done: "完了：パッドは Pocket Pad FM-1 {v} で動いています。",
    failed: "パッドは何も変更されていません：{why}",
    noFiles: "ファームウェアを読み込めませんでした。ページを再読み込みしてください。",
    browser: "このブラウザは Web MIDI に対応していません。コンピュータの Chrome か Edge で開いてください。",
    https: "このページは https で開いてください。そうでないとブラウザが MIDI を使わせません。",
    r0: "パッドが受け付けませんでした。", r2: "ファームウェアがパッドには大きすぎます。", r3: "パッドがフラッシュを消去できませんでした。",
    r4: "パッドがフラッシュに書き込めませんでした。", r5: "書き込んだデータが送ったとおりに読み出せませんでした。", r6: "データの一部が欠けました。",
    r7: "ファームウェアが完全に届きませんでした。", r8: "このファイルはパッドが起動できるファームウェアではありません。", r9: "パッドはアップデート中ではありませんでした。",
    rold: "このパッドのファームウェアは MIDI でアップデートできません。", rprotocol: "このパッドのアップデート機能は別の版です。",
    moreTitle: "そのほか",
    more: "<ul><li><a href=\"../manual/index.html\">マニュアル</a>：演奏、プリセット、パッドの色、FM-1。</li>" +
      "<li><a href=\"../presets.html\">プリセット</a>：MIDI チャンネル、ノート、ベロシティ、アフタータッチ、色、スクリーンセーバーをブラウザで編集（英語）。</li>" +
      "<li><a href=\"../index.html\">バックアップと書き込み</a>：初回インストール、バックアップ、アップデートモードのパッド（英語）。</li></ul>",
    stockTitle: "工場出荷時のファームウェアに戻す",
    stock: "<p>Pocket Pad FM-1 1.2.0 以降は、初回インストールの前に<a href=\"../index.html\">書き込みページ</a>で保存したバックアップ（.zip）から、" +
      "工場出荷時のファームウェアを書き戻せます。古いバージョンの場合は、先に上のボタンでアップデートしてください。</p>" +
      "<p><b>バックアップが必要です。</b>工場出荷時のファームウェアはどこからもダウンロードできません。このパッド自身のバックアップが最適ですが、" +
      "同じ機種なら他のパッドのバックアップでも戻せます。パッド固有の調整データと Bluetooth のデータは書き換えないためです。" +
      "M-VAVE と Donner のファームウェアはそのデータを別の場所に置くので、別の機種のバックアップはパッドが受け付けません。</p>" +
      "<p>所要時間は約 1 分です。最後にパッドが自動で再起動し、パッドが消灯したままインストーラーが約 15 秒間作業します。電源は入れたままにしてください。" +
      "その間に 2 回、ほんの一瞬だけ、電源が切れると追加のハードウェアでしか直せなくなるタイミングがあります。ケーブルが抜けてもパッドのバッテリーで動き続けます。</p>",
    rsChoose: "バックアップを選択…",
    rsNoFile: "バックアップはまだ選ばれていません。",
    rsAgree: "完了するまでパッドの電源を入れたままにします。",
    rsRisk: "自己責任で行います。Pocket Pad FM-1 とその作者は、エラー、パッドの故障、バックアップの紛失、その他いかなる不具合についても責任を負いません。",
    rsButton: "工場出荷時のファームウェアに戻す",
    rsChecking: "バックアップを確認中…",
    rsPicked: "{name}：{v} のバックアップです。確認できました。",
    rsLooking: "パッドを探しています…",
    rsNone: "Pocket Pad FM-1 で動いているパッドが見つかりません。接続して電源を入れてください。",
    rsAlready: "このパッドはすでに工場出荷時のファームウェアで動いています。",
    rsSending: "工場出荷時のファームウェアを送信中… {pct}%",
    rsInstalling: "パッドが再起動し、インストーラーが工場出荷時のファームウェアを書き戻しています。電源を入れ、接続したままにしてください…",
    rsVerifying: "工場出荷時のファームウェアに戻りました。バックアップと比べるため読み出しています… {pct}%",
    rsDone: "完了：パッドは工場出荷時のファームウェアで動いており、フラッシュ上のファームウェアはバックアップと 1 バイト残らず同じです。" +
      "Pocket Pad FM-1 を再びインストールするには<a href=\"../index.html\">書き込みページ</a>を使ってください。",
    rsDiffer: "工場出荷時のファームウェアは動いていますが、フラッシュの {n} セクターがバックアップと異なります。バックアップを保管し、" +
      "<a href=\"https://github.com/substatica/pocket-pad-fm1/issues\">Issues</a> で報告してください。",
    rsNotBack: "工場出荷時のファームウェアが 1 分たっても応答しません。さらに 1 分ほど接続して電源を入れたままにしてから、電源を入れ直してください。" +
      "工場出荷時のファームウェアが起動するはずです。パッドが消灯したままなら <a href=\"https://github.com/substatica/pocket-pad-fm1/issues\">Issues</a> で報告してください。",
    rsFailed: "完了しませんでした：{why}",
    rsNoInstaller: "書き戻し用のインストーラーを読み込めませんでした。ページを再読み込みしてください。",
    rs0: "パッドが受け付けませんでした。", rs2: "データの大きさが正しくありません。", rs3: "パッドがフラッシュを消去できませんでした。",
    rs4: "パッドがフラッシュに書き込めませんでした。", rs5: "書き込んだデータが送ったとおりに読み出せませんでした。", rs6: "データの一部が欠けました。",
    rs7: "データが完全に届きませんでした。", rs8: "バックアップのファームウェアがそれ自体のチェックに通りません。", rs9: "パッドは何も受け付けていませんでした。",
    rs10: "このパッドのファームウェアが大きすぎて、書き戻しに必要な空きがありません。", rs11: "バックアップのファームウェアが工場出荷時の配置になっていません。",
    rs12: "インストーラーがこのファームウェアの知っているものではありません。ページを再読み込みしてください。",
    rs13: "パッドがブートローダーの控えを保存できませんでした。何も変更されていません。",
    rs14: "引き渡しが正しく読み出せなかったため、元に戻しました。パッドは以前のままです。",
    rs15: "引き渡しも、その取り消しも正しく読み出せませんでした。パッドの電源を入れ、接続したまま、もう一度ボタンを押してください。",
    rsOld: "このパッドのファームウェアはまだ対応していません。先に上のボタンで Pocket Pad FM-1 {v} をインストールしてください。",
    rs16: "これは別の機種のバックアップです。その工場出荷時のファームウェアは、パッドのデータ（Bluetooth、調整データ）をこのパッドとは別の場所に置きます。同じ機種のバックアップを選んでください。",
    rsZip: "ZIP ファイルではありません。", rsZipBad: "ZIP ファイルが壊れています。", rsZipPacked: "このページでは読めない形式で圧縮された ZIP ファイルです。",
    rsNotBackup: "工場出荷時のファームウェアのバックアップではありません。初回インストールの前に書き込みページで保存した .zip を選んでください。",
    rsAfterInstall: "このバックアップは初回インストールの後に作られたもので、工場出荷時のファームウェアが入っていません。",
    rsInfo: "info.json を読めません。", rsDamaged: "バックアップが保存時のチェックサムと一致しません。ファイルが壊れています。",
    rsChecks: "バックアップの工場出荷時のファームウェアがそれ自体のチェックに通りません。",
    rsLayout: "バックアップのフラッシュが、このページの知っているパッドの配置になっていません。", rsMixed: "バックアップの raw.bin と view.bin が同じフラッシュのものではありません。",
    rsPkg: "書き戻し用のインストーラーが大きすぎます。",
    buyTitle: "パッドを入手",
    buy: "<ul><li>M-VAVE SMC-PAD Pocket: <a href=\"https://referrals.substatica.com/?sku=pocket-pad\" target=\"_blank\" rel=\"sponsored noopener\">Amazon</a>, <a href=\"https://referrals.substatica.com/?sku=ali-express-pocket-pad\" target=\"_blank\" rel=\"sponsored noopener\">AliExpress</a></li>" +
      "<li>Donner Starrypad Mini: <a href=\"https://referrals.substatica.com/?sku=starrypad-mini\" target=\"_blank\" rel=\"sponsored noopener\">Amazon</a></li></ul>" +
      "<p class=\"small\">紹介リンクです。ここから購入すると、価格はそのままでこのプロジェクトの支援になります。</p>",
    footer: "非公式：M-VAVE や Donner によるもの・承認を受けたものではありません。ブートローダーは " +
      "<a href=\"https://github.com/DRCRecoveryData/open-smc-pad-pocket\">open-smc-pad-pocket</a>（MIT）のものです。ソースコード：<a href=\"https://github.com/substatica/pocket-pad-fm1\">github.com/substatica/pocket-pad-fm1</a>（MIT）",
    rescue: "うまくいかないときは：パッドに Pocket Pad FM-1 1.3.0 以降が入っていれば、<a href=\"https://github.com/substatica/m-pad-flasher/releases\">M-Pad-Flasher</a>（Windows・macOS・Linux）で USB ケーブル経由でパッドのフラッシュ全体をバックアップ・復元でき、書き込みページで保存したバックアップから工場出荷時のファームウェアにも戻せます。ファームウェアがまったく起動しないときは、下の段の両端のパッドを押しながら電源を入れ、書き込みページからもう一度書き込んでください。",
    disclaimer: "無保証：Pocket Pad FM-1 は現状のまま提供されます。作者は、エラー、パッドの故障や使用不能、バックアップの紛失、その他いかなる不具合についても責任を負いません。インストール、バックアップ、工場出荷時への復元はすべて自己責任で行ってください。",
    manual: "マニュアル",
    mIntro: "Pocket Pad FM-1 はパッドを USB ホストにします。USB ケーブルで FM-1 につなぐと、パッドで演奏できます。コンピュータにつなげば、ふつうの USB MIDI パッドです。",
    mPlayTitle: "演奏",
    mPlay: "<p>パッドは USB MIDI デバイスとして起動します。コンピュータが使っていない間は、2秒ごとに USB デバイスを探します。見つかるとそのホストになり、" +
      "外すとデバイスに戻ります。FM-1 側は、USB で MIDI ノートを受け取るファームウェアであれば特別な対応はいりません。</p>" +
      "<p>パッドを FM-1 の USB 端子につなぎ、両方の電源を入れれば演奏できます。</p>",
    mColoursTitle: "パッドの色",
    mColours: "<table><tr><td>プリセットの色</td><td>コンピュータか FM-1 に接続中：演奏できます。上段の現在のプリセットのパッドが明るくなります。</td></tr>" +
      "<tr><td>同じ色で暗め</td><td>何もつながっていません。</td></tr>" +
      "<tr><td><span class=\"pad\" style=\"background:#ffa51e\"></span>オレンジの点滅</td><td>デバイスが見つかり、設定中です。</td></tr>" +
      "<tr><td><span class=\"pad\" style=\"background:#e8321f\"></span>赤の点滅</td><td>デバイスが応答しません。3秒ごとに再試行します。</td></tr>" +
      "<tr><td><span class=\"pad\" style=\"background:#9a45e6\"></span>紫の点滅</td><td>デバイスに MIDI 入力がありません。</td></tr>" +
      "<tr><td>白く満ちていく</td><td>ファームウェアのアップデートを受信中です。</td></tr></table>",
    mPresetsTitle: "プリセット",
    mPresets: "<p>プリセットは4つ：MIDI チャンネル、パッドごとのノート、ベロシティの範囲、アフタータッチ（オフ、パッドごと、チャンネル）。" +
      "初期状態ではチャンネル 1〜4 のノート 36〜51 です。</p><ul>" +
      "<li><b>電源投入時：</b>上段のパッド 13〜16 のどれかを押しながら電源を入れます。先にケーブルを抜いてください（スイッチでは USB 電源が切れません）。選んだプリセットは記憶されます。</li>" +
      "<li><b>演奏中</b>（初期状態ではオフ）：<a href=\"../presets.html\">プリセットエディター</a>で、メニュー専用のパッド（音は鳴りません）か、同時に押す2つのパッドを選びます。" +
      "上段が光ったら、パッド 13〜16 でプリセット 1〜4 を選びます。ほかのパッドか5秒でキャンセルします。</li>" +
      "<li><b>ブラウザで：</b><a href=\"../presets.html\">プリセットエディター</a>でプリセット、色（FM-1 の各カラーに合わせたパレットか自分の色）、スクリーンセーバーを編集できます。</li></ul>" +
      "<p>書き込みやアップデートをしてもプリセットは消えません。</p>",
    mIntroTitle: "イントロ",
    mIntroAnim: "電源を入れると、パッドがパレットの色で短いアニメーションを再生し、その後いつもの明かりがフェードインします。初期設定は Sweep。プリセットエディターで Count-in、Level meter、Drum hit、Arpeggio、またはなしを選べます。パッドを叩くとすぐに終わり、その音が鳴ります。",
    mSaverTitle: "スクリーンセーバー",
    mSaver: "初期状態ではオフ。プリセットエディターで種類（Breathe、Waves、Cycle、Fire、Rain、Sparkle、Ripples、Plasma、Comet、ミックス）と、最後に叩いてから始まるまでの時間（15秒〜30分）を選びます。叩くと止まり、音も鳴ります。",
    mFm1Title: "FM-1 のファームウェア",
    mFm1: "USB で MIDI ノートを受け取る FM-1 のファームウェアなら演奏できます。ファームウェアはさらに、プリセットの読み出し、パッドの点灯、プリセットの切り替えもできます。" +
      "詳しくは <a href=\"https://github.com/substatica/pocket-pad-fm1/blob/main/docs/FM1.md\">docs/FM1.md</a> にあります。FM-1 から返ってくるノートでもパッドが光ります。" +
      "FM-1 用ファームウェア Felucca の派生版 <a href=\"https://substatica.github.io/felucca-pad/\">felucca-pad</a> はそのすべてに対応しています。パッドで選択中のトラックを演奏し、ステップ画面ではドラムのレーンを選べます。",
    mRescueTitle: "パッドが起動しないとき",
    mRescue: "下段の両端のパッドを押しながら電源を入れると、パッドは消灯したままアップデートモードで待機します。<a href=\"../index.html\">書き込みページ</a>でファームウェアを書き戻せます。",
    mFactoryTitle: "工場出荷時のファームウェアに戻す",
    mFactory: "1.2.0 以降は、<a href=\"../install/index.html\">インストールページ</a>の最後の項目で、初回インストールの前に書き込みページで保存したバックアップ（このパッドのもの、または同じ機種の他のパッドのもの）から工場出荷時のファームウェアに戻せます。バックアップがなければ戻せません。所要時間は約 1 分です。ページに完了と表示されるまでパッドの電源を入れたままにしてください。",
    navInstall: "インストール",
    navFlash: "バックアップと書き込み",
    navPresets: "プリセット",
  },
};

let current = (() => {
  try { const s = localStorage.getItem("pocket-lang"); if (s in TEXTS) return s; } catch {}
  return (navigator.language || "").startsWith("ja") ? "ja" : "en";
})();

export const lang = () => current;
export function setLang(l) {
  if (!(l in TEXTS)) return;
  current = l;
  try { localStorage.setItem("pocket-lang", l); } catch {}
}
export function t(key, vars = {}) {
  const s = TEXTS[current][key] ?? TEXTS.en[key] ?? key;
  return s.replace(/\{(\w+)\}/g, (_, k) => (vars[k] ?? ""));
}
export const KEYS = { en: Object.keys(TEXTS.en), ja: Object.keys(TEXTS.ja) };
