import { mount } from 'svelte';
import App from './App.svelte';
import './app.css';

const target = document.getElementById('app');
if (!target) {
  document.body.innerHTML = '<div id="app"></div>';
}

const app = mount(App, {
  target: document.getElementById('app')!
});

export default app;