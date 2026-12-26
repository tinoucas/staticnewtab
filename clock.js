// Static New Tab — optional clock (hours:minutes, with the date in small
// under it) above the address bar.
// Setting in chrome.storage.local "clock": { show, hour12 }; off by default,
// and the format defaults to the locale's (Edit → Clock…).

(() => {
  const KEY = 'clock';

  const clock = document.getElementById('clock');
  const dialog = document.getElementById('clock-dialog');
  const showBox = document.getElementById('clock-show');
  const formatSelect = document.getElementById('clock-format');

  const localeHour12 = !!new Intl.DateTimeFormat(undefined, { hour: 'numeric' }).resolvedOptions().hour12;
  const dateFormat = new Intl.DateTimeFormat(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  let settings = { show: false, hour12: localeHour12 };
  let timer = 0;

  function render() {
    const now = new Date();
    const h = now.getHours();
    const mm = String(now.getMinutes()).padStart(2, '0');
    const date = document.createElement('div');
    date.className = 'clock-date';
    date.textContent = dateFormat.format(now);
    if (settings.hour12) {
      const ampm = document.createElement('span');
      ampm.className = 'clock-ampm';
      ampm.textContent = h < 12 ? 'AM' : 'PM';
      clock.replaceChildren(`${h % 12 || 12}:${mm}`, ampm, date);
    } else {
      clock.replaceChildren(`${String(h).padStart(2, '0')}:${mm}`, date);
    }
  }

  // Redraw at the start of each minute. Timers in background tabs can be
  // late, so redraw too when the page is shown again.
  function tick() {
    clearTimeout(timer);
    if (!settings.show) return;
    render();
    const now = new Date();
    timer = setTimeout(tick, 60000 - (now.getSeconds() * 1000 + now.getMilliseconds()) + 50);
  }

  function apply(value) {
    settings = {
      show: value?.show === true,
      hour12: typeof value?.hour12 === 'boolean' ? value.hour12 : localeHour12,
    };
    clock.hidden = !settings.show;
    tick();
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') tick();
  });

  // -------------------------------------------------------------------------
  // Edit → Clock…: changes apply at once.

  function syncDialog() {
    showBox.checked = settings.show;
    formatSelect.value = settings.hour12 ? '12' : '24';
    formatSelect.disabled = !settings.show;
  }

  function save() {
    chrome.storage.local.set({ [KEY]: { show: showBox.checked, hour12: formatSelect.value === '12' } });
  }

  document.getElementById('open-clock').addEventListener('click', () => {
    syncDialog();
    dialog.showModal();
  });
  showBox.addEventListener('change', save);
  formatSelect.addEventListener('change', save);

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes[KEY]) return;
    apply(changes[KEY].newValue);
    if (dialog.open) syncDialog();
  });

  chrome.storage.local.get(KEY).then((data) => apply(data[KEY]));
})();
