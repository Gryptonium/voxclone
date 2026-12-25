import type { Config } from 'tailwindcss';

const config: Config = {
  darkMode: 'class',
  content: ['./src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        // Graphite control-room neutrals (dark surfaces / light text)
        ink: {
          50: '#f5f6f8',
          100: '#eceef1',
          200: '#d6dae0',
          300: '#b4bbc6',
          400: '#8d96a4',
          500: '#6e7887',
          600: '#575f6e',
          700: '#454c59',
          800: '#2e343f',
          900: '#22262f',
          950: '#161920',
        },
        // Cool studio daylight (light-mode background)
        paper: {
          50: '#f6f7f4',
          100: '#eff1ec',
          200: '#e2e5de',
          300: '#cdd2c9',
          400: '#afb6aa',
          500: '#939b8e',
          600: '#767e72',
          700: '#5f665b',
          800: '#4b5148',
          900: '#3a3f38',
        },
        // Raised panels in dark mode
        graphite: {
          800: '#262b35',
          900: '#1c2027',
          950: '#171b21',
        },
        // Golden console lamp / VU-meter amber
        signal: {
          50: '#fdf8ee',
          100: '#f9edd3',
          200: '#f2dca5',
          300: '#eac571',
          400: '#e5b04a',
          500: '#dd9a2b',
          600: '#c5811e',
          700: '#a5681a',
          800: '#82511a',
          900: '#6a4319',
        },
        // Recording red
        rec: {
          50: '#fef1f0',
          100: '#fcddd9',
          200: '#f9b9b2',
          300: '#f48d83',
          400: '#ee5f54',
          500: '#e0453a',
          600: '#c23128',
          700: '#a12922',
          800: '#84241e',
          900: '#6e211c',
        },
        // Phosphor green (ready / live / success)
        meter: {
          50: '#eef9f3',
          100: '#d7f0e2',
          200: '#ade0c5',
          300: '#7cc9a2',
          400: '#50b081',
          500: '#359867',
          600: '#287a53',
          700: '#216143',
          800: '#1c4e37',
          900: '#17402e',
        },
      },
      fontFamily: {
        display: ['var(--font-display)', 'ui-sans-serif', 'system-ui', 'sans-serif'],
        sans: ['var(--font-sans)', 'ui-sans-serif', 'system-ui', 'sans-serif'],
        mono: ['var(--font-mono)', 'ui-monospace', 'SFMono-Regular', 'Menlo', 'monospace'],
      },
    },
  },
  plugins: [],
};

export default config;
