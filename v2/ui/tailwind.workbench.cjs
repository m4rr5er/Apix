const base = require('./tailwind.notebook.cjs');
module.exports = { ...base, important: '.workbench-scope', content: ['./src/workbench/**/*.{ts,tsx}', './src/pages/RoomPage.tsx','./src/components/Sidebar.tsx', './src/pages/EmployeeAvatar.tsx', './src/components/ui-shadcn/choice.tsx', './src/components/ExitGuard.tsx', './src/components/DraftRecovery.tsx'] };
