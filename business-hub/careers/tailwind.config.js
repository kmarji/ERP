/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: { extend: {
      fontFamily: { sans: ['var(--font)'] }, colors: { slate: Object.fromEntries([50, 100, 200, 300, 400, 500, 600, 700, 800, 900].map((s) => [s, `rgb(var(--n-${s}) / <alpha-value>)`])), brand: Object.fromEntries([50, 100, 200, 300, 400, 500, 600, 700, 800, 900].map((s) => [s, `rgb(var(--brand-${s}) / <alpha-value>)`])) } } },
  plugins: [],
};
