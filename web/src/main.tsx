import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import './styles.css'

// Precached shell, activated on the next load. On a ship's Wi-Fi the app is only
// guaranteed to open if it was ever opened while the network was up, which is
// exactly what a service worker gives us for free. vite-plugin-pwa registers it
// itself -- registerType 'autoUpdate' makes it inject the registration at build
// time -- so calling registerSW here would only register the same script twice.
const rootEl = document.getElementById('root')
if (!rootEl) throw new Error('Root element #root not found')

createRoot(rootEl).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
