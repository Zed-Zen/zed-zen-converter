import React from 'react';
import { createRoot } from 'react-dom/client';
// bundled so the app never contacts Google Fonts
import '@fontsource/montserrat/latin-400.css';
import '@fontsource/montserrat/latin-ext-400.css';
import '@fontsource/montserrat/latin-500.css';
import '@fontsource/montserrat/latin-ext-500.css';
import '@fontsource/montserrat/latin-600.css';
import '@fontsource/montserrat/latin-ext-600.css';
import '@fontsource/montserrat/latin-700.css';
import '@fontsource/montserrat/latin-ext-700.css';
import './styles.css';
import App from './App';

const root = createRoot(document.getElementById('root'));
root.render(<App />);
