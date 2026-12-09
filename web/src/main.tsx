import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { registerSW } from 'virtual:pwa-register'
import App from './App'
import './styles.css'

// Precached shell, activated on the next load. On a ship's Wi-Fi the app is only
// guaranteed to open if it was ever opened while the network was up, which is
// exactly what a service worker gives us for free.
registerSW({ immediate: true })

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
