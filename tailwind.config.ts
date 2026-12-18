import type { Config } from 'tailwindcss'

// "Void" palette: near-black with deep violets and fuchsia accents
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        void: {
          bg: '#06030c',
          surface: '#110a1d',
          hover: '#1b1030',
          muted: '#a495c7',
          accent: '#e639c4', // fuchsia
          violet: '#8b5cf6',
          deep: '#3b0764',
        },
      },
      animation: {
        'pulse-slow': 'pulse 3s cubic-bezier(0.4, 0, 0.6, 1) infinite',
        glow: 'glow 2.4s ease-in-out infinite',
        'glow-row': 'glow-row 2.4s ease-in-out infinite',
        float: 'float 6s ease-in-out infinite',
        nebula: 'nebula 28s ease-in-out infinite alternate',
      },
      keyframes: {
        glow: {
          '0%, 100%': {
            boxShadow: '0 0 12px rgba(230,57,196,0.45), 0 0 28px rgba(139,92,246,0.25)',
          },
          '50%': {
            boxShadow: '0 0 22px rgba(230,57,196,0.75), 0 0 48px rgba(139,92,246,0.45)',
          },
        },
        // Tighter glow for list rows, so the scroll container padding can hold it
        'glow-row': {
          '0%, 100%': {
            boxShadow: '0 0 8px rgba(230,57,196,0.45), inset 0 0 10px rgba(139,92,246,0.2)',
          },
          '50%': {
            boxShadow: '0 0 14px rgba(230,57,196,0.8), inset 0 0 14px rgba(139,92,246,0.35)',
          },
        },
        float: {
          '0%, 100%': { transform: 'translateY(0)' },
          '50%': { transform: 'translateY(-8px)' },
        },
        nebula: {
          '0%': { transform: 'translate(0, 0) scale(1)' },
          '100%': { transform: 'translate(6%, 4%) scale(1.15)' },
        },
      },
    },
  },
  plugins: [],
} satisfies Config
