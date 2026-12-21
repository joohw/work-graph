import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { GroupView } from './GroupView';
import './styles.css';

// "?group=<id>" opens the read-only inside view of a group in its own window.
const groupId = new URLSearchParams(window.location.search).get('group');

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {groupId ? <GroupView groupId={groupId} /> : <App />}
  </StrictMode>,
);
