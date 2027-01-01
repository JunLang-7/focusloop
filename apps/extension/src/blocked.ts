if (/^zh(?:-|$)/i.test(chrome.i18n.getUILanguage())) {
  document.documentElement.lang = 'zh-Hans';
  document.title = '今日已达限额 · FocusLoop';
  document.querySelector('h1')!.textContent = '今日已达限额';
  const paragraphs = document.querySelectorAll('main p');
  paragraphs[0]!.textContent = '先回到学习任务吧。这个网站明天可以再用。';
  paragraphs[1]!.textContent =
    '还需要一点时间？打开电脑端的“每日使用限额”。如果有“仅今天加 5 分钟”选项，点一下，再重新打开网站。';
}
export {};
