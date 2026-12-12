// Расширение подключается только к временной тестовой копии новеллы на диске.
window.VN_USER = {
  // Открываем вкладку через штатные кнопки, затем передаём управление системной автоматизации.
  async init(api) {
    const full = location.pathname.endsWith('/full/index.html');
    const view = full ? 'full' : 'resources';
    const button = document.getElementById('btnPrintGraph');
    try {
      if (!api.isLocal) throw new Error('Ожидался локальный запуск');
      document.getElementById('btnStats').click();
      document.getElementById(full ? 'btnShowFullGraph' : 'btnShowResourcesGraph').click();
      const until = Date.now() + 45000;
      while (button.disabled || !button.getClientRects().length) {
        if (Date.now() > until) throw new Error('Не дождались готовности графа');
        await new Promise(requestAnimationFrame);
      }
      const images = document.querySelectorAll('#mermaidGraph img');
      if (images.length !== (full ? 6 : 4)) throw new Error('Неверное число миниатюр');
      for (const image of images) {
        if (!image.complete || !image.naturalWidth) throw new Error('Не загрузилась миниатюра');
      }
      await document.fonts.ready;
      document.getElementById('zoomInBtn').click();
      await new Promise(requestAnimationFrame);
      // Заголовок попадает в дамп AXWindow при сбое. Различаем получение пробела,
      // активацию кнопки, переход движка к graph-* и закрытие диалога.
      window.addEventListener('keydown', function handleSpace(event) {
        if (document.title !== 'VNV-ready-' + view || event.code !== 'Space' || event.repeat || !event.isTrusted) return;
        document.title = 'VNV-space-' + view;
        // Если фокус сместился внутри страницы, запускаем штатный обработчик тем же нажатием.
        if (event.target !== button) {
          event.preventDefault();
          button.click();
        }
      }, true);
      // Фаза захвата позволяет отметить клик до обработчика печати движка.
      button.addEventListener('click', function markClick() {
        document.title = 'VNV-click-' + view;
      }, { capture: true, once: true });
      // Отдельно отмечаем закрытие панели, если Safari вернул управление без сохранения.
      window.addEventListener('afterprint', function markClosed() {
        document.title = 'VNV-afterprint-' + view;
      }, { once: true });
      // Не посылаем системный пробел в неактивную вкладку.
      button.focus();
      while (!document.hasFocus() || document.visibilityState !== 'visible') {
        if (Date.now() > until) throw new Error('Вкладка Safari не получила фокус');
        await new Promise(requestAnimationFrame);
      }
      if (document.activeElement !== button) button.focus();
      if (document.activeElement !== button) throw new Error('Кнопка печати не получила фокус');
      document.title = 'VNV-ready-' + view;
    } catch (error) {
      document.title = 'VNV-error-' + error.message;
    }
  }
};
