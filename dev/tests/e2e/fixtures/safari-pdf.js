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
      // Системный пробел на кнопке сохраняет пользовательскую активацию для настоящего window.print().
      button.focus();
      if (document.activeElement !== button) throw new Error('Кнопка печати не получила фокус');
      document.title = 'VNV-ready-' + view;
    } catch (error) {
      document.title = 'VNV-error-' + error.message;
    }
  }
};
