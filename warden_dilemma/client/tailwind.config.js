/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        hand: ['"Patrick Hand"', '"Comic Neue"', 'system-ui', 'sans-serif'],
        log: ['VT323', 'ui-monospace', 'monospace'],
      },
      colors: {
        ink: { DEFAULT: '#222222', 2: '#555555', 3: '#8a8a8a', 4: '#bdbdbd' },
        hi: { DEFAULT: '#ffe14d', soft: '#fff4b8' },
        steel: '#4a4a4a',
      },
    },
  },
  plugins: [],
};
