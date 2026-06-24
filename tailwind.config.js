import daisyui from 'daisyui'

/** @type {import('tailwindcss').Config} */
export default {
  content: ['./src/**/*.{html,js,svelte,ts}'],
  plugins: [daisyui],
  darkMode: ['class', '[data-theme="dark"]'],
  daisyui: {
    themes: ['light', 'dark']
  }
}
