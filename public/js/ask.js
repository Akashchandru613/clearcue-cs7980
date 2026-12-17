// A yes/no question drawn in the page (a <dialog>), in place of the browser's confirm(): some embedded browsers
// (an app's preview pane, some in-app browsers) block confirm() without a word, which reads as "Cancel", so
// a button behind it seemed to do nothing (Release to student, 16 Dec).
export function ask(message, { ok = 'OK', cancel = 'Cancel', danger = false } = {}) {
  return new Promise((resolve) => {
    const dialog = document.createElement('dialog');
    dialog.className = 'ask-dialog';
    const text = document.createElement('p');
    text.textContent = message;
    const row = document.createElement('div');
    row.className = 'ask-row';
    const no = Object.assign(document.createElement('button'), { type: 'button', className: 'btn', textContent: cancel });
    const yes = Object.assign(document.createElement('button'), { type: 'button', className: `btn ${danger ? 'danger' : 'primary'}`, textContent: ok });
    row.append(no, yes);
    dialog.append(text, row);
    let answer = false;
    no.onclick = () => dialog.close();
    yes.onclick = () => ((answer = true), dialog.close());
    dialog.addEventListener('close', () => (dialog.remove(), resolve(answer))); // Esc closes it too: a "no"
    document.body.append(dialog);
    dialog.showModal();
    yes.focus();
  });
}
