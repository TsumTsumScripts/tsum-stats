import {mount} from 'svelte';
import './styles.css';
import App from './App.svelte';
import {companionSession, gate, isCompanion, isPublic, publicSession} from './lib/companion.js';

// The GAP Companion viewer starts once it has its token (a code to redeem, or this tab's);
// without one it says how to open it instead.
// A public page starts once its Worker says the page is shown.
if (isCompanion() || isPublic()) {
  (isPublic() ? publicSession() : companionSession()).then(
    () => mount(App, {target: document.getElementById('app')}),
    e => gate(e.reason ?? 'offline'),
  );
} else {
  mount(App, {target: document.getElementById('app')});
}
