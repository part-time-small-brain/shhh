import '@fontsource-variable/archivo/wght.css'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { Root } from './Root.tsx'
import { restoreTheme } from './theme.ts'
import './theme.css'

restoreTheme()
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Root />
  </StrictMode>,
)
