// 画面が一瞬白く光らないように、テーマだけ先に決める
(function () {
  try {
    var t = JSON.parse(localStorage.getItem('dopahen.theme') || '"dark"');
    document.documentElement.dataset.theme = t === 'light' ? 'light' : 'dark';
    var showReal = JSON.parse(localStorage.getItem('dopahen.showReal') || 'true');
    if (!showReal) document.documentElement.classList.add('hide-real');
  } catch (e) { /* 既定のまま */ }
})();
