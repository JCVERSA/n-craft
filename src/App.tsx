import { DialogProvider } from './components/DialogProvider.tsx';
import { MotionProvider } from './motion/MotionProvider.tsx';
import { LivePanelView } from './views/LivePanelView.tsx';

export default function App() {
  return (
    <MotionProvider>
      <DialogProvider>
        <LivePanelView />
      </DialogProvider>
    </MotionProvider>
  );
}
