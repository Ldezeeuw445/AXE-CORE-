/**
 * Ingang van een bureaubladwidget (widget.html?w=<id>), geopend door
 * src-tauri/src/widgets.rs. Bewust niet main.tsx: geen router, geen app-store,
 * geen 5 MB aan tabs -- alleen de ene widget en zijn bron.
 *
 * `?ontwerp=1` (alleen npm run dev) toont alle widgets naast elkaar op een
 * nep-bureaublad, zodat het ontwerp zonder build te bekijken is.
 */
import { createRoot } from 'react-dom/client';
import '@/design/bureaublad-widget.css';
import { BureaubladWidget } from '@/presentation/widgets/BureaubladWidget';
import { WIDGETS } from '@/domain/bureaubladWidgets';

const params = new URLSearchParams(window.location.search);
const id = params.get('w') ?? '';
const root = createRoot(document.getElementById('axw-root')!);

if (import.meta.env.DEV && !id) {
  document.body.classList.add('axw-ontwerp');
  root.render(
    <div className="axw-ontwerp-raster">
      {WIDGETS.map((w) => (
        <div key={w.id} className="axw-ontwerp-vak" data-w={w.id}>
          <BureaubladWidget id={w.id} />
        </div>
      ))}
    </div>,
  );
} else {
  root.render(<BureaubladWidget id={id} />);
}
