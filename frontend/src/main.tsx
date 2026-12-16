import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { VisibleTableScrollbars } from './components/VisibleTableScrollbars'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
    <VisibleTableScrollbars />
  </StrictMode>,
)
