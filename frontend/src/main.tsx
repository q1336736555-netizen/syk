import { createRoot } from 'react-dom/client'
import App from './App'
import './styles/index.css'

try {
  // A desktop launch gets a new port. Cookies carry this display preference across ports.
  const desktop = document.querySelector('meta[name="oncovault-token"]')
  const theme = desktop
    ? document.cookie.match(/(?:^|; )oncovault_theme=(night|day)(?:;|$)/)?.[1]
    : localStorage.getItem('oncovault.theme')
  document.documentElement.dataset.theme = theme === 'night' ? 'night' : 'day'
} catch {
  document.documentElement.dataset.theme = 'day'
}
createRoot(document.getElementById('root')!).render(<App />)
