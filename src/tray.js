const { invoke } = window.__TAURI__.core;
const { getCurrentWindow } = window.__TAURI__.window;

const win = getCurrentWindow();
win.listen('tauri://blur', () => invoke('close_tray_menu'));
win.listen('tauri://focus', () => refresh());

document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') invoke('close_tray_menu');
});

const check = document.getElementById('mi-check');

async function refresh() {
    const on = await invoke('autostart_enabled');
    check.classList.toggle('on', on);
    check.textContent = on ? '✓' : '';
}
refresh();

document.getElementById('mi-capture').addEventListener('click', () => invoke('tray_capture'));
document.getElementById('mi-autostart').addEventListener('click', async () => {
    await invoke('autostart_toggle');
    refresh();
});
document.getElementById('mi-quit').addEventListener('click', () => invoke('quit_app'));