# Overlanding Maps

A simplified, read-only version of the overlanding country and border information system. This application displays interactive maps with overlanding difficulty ratings and border status information.

## Development Environment Setup

### Prerequisites

Before you begin, ensure you have the following installed on your system:

#### Node.js and npm
This project requires Node.js 18 or higher.

**Check if you have Node.js installed:**
```bash
node --version
npm --version
```

**Install Node.js:**
- **macOS**: 
  ```bash
  # Using Homebrew
  brew install node
  
  # Or download from https://nodejs.org/
  ```
- **Linux**:
  ```bash
  # Using nvm (recommended)
  curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.39.0/install.sh | bash
  nvm install 18
  nvm use 18
  ```
- **Windows**: Download from [nodejs.org](https://nodejs.org/)

#### Git
```bash
# macOS
brew install git

# Linux
sudo apt-get install git  # Debian/Ubuntu
sudo yum install git      # CentOS/RHEL
```

### Installation Steps

1. **Clone the repository:**
   ```bash
   git clone <repository-url>
   cd overlanding-maps
   ```

2. **Install dependencies:**
   ```bash
   npm install
   ```
   
   This will install all required packages including:
   - Next.js 14 (React framework)
   - React 18
   - TypeScript
   - MapLibre GL JS (mapping library)
   - Tailwind CSS (styling)
   - Firebase SDK
   - And other dependencies listed in `package.json`

3. **Set up environment variables:**
   ```bash
   cp .env.example .env
   ```
   
   Edit `.env` and add your Firebase configuration:
   ```env
   FIREBASE_SERVICE_ACCOUNT_KEY={"type":"service_account","project_id":"your-project-id",...}
   NEXT_PUBLIC_FIREBASE_CONFIG={"apiKey":"your-api-key","authDomain":"your-project.firebaseapp.com",...}
   BUILD_TIME=2024-01-01T00:00:00.000Z
   ```

4. **Run the development server:**
   ```bash
   npm run dev
   ```
   
   The application will start at [http://localhost:3000](http://localhost:3000)

5. **Build for production:**
   ```bash
   npm run build
   npm start
   ```

### Available Scripts

- `npm run dev` - Start development server with hot reload
- `npm run build` - Build the application for production
- `npm run build:data` - Build data files from Firebase
- `npm run build:data:skip-validation` - Build data without validation
- `npm start` - Start production server
- `npm run lint` - Run ESLint for code quality checks

### Project Structure

```
overlanding-maps/
├── src/
│   ├── app/                 # Next.js app directory (App Router)
│   ├── components/          # React components
│   ├── contexts/            # React contexts
│   ├── hooks/               # Custom React hooks
│   ├── lib/                 # Utility libraries
│   └── types/               # TypeScript type definitions
├── public/                  # Static assets
│   ├── data/                # GeoJSON data files
│   └── flags/               # Country flag images
├── scripts/                 # Build and utility scripts
├── docs/                    # Documentation
├── .env.example             # Environment variables template
├── next.config.js           # Next.js configuration
├── tailwind.config.js       # Tailwind CSS configuration
└── tsconfig.json            # TypeScript configuration
```

### Technology Stack

- **Framework**: Next.js 14 (React 18)
- **Language**: TypeScript 5
- **Styling**: Tailwind CSS 3
- **Mapping**: MapLibre GL JS 4
- **Base Map**: Custom style from `public/styles/basemap.json`
- **Database**: Firebase Firestore (read-only)
- **Map Format**: PMTiles, GeoJSON
- **Build Tools**: PostCSS, Autoprefixer

### Map Configuration

The map uses custom MapLibre styles with multi-language support:

**Base Map Styles:**
- `public/styles/basemap.json` - English (default, uses `{name}`)
- `public/styles/basemap-fr.json` - French (uses `{name_fr}`)
- `public/styles/basemap-de.json` - German (uses `{name_de}`)
- `public/styles/basemap-es.json` - Spanish (uses `{name_es}`)
- `public/styles/basemap-pt.json` - Portuguese (uses `{name_pt}`)
- `public/styles/basemap-it.json` - Italian (uses `{name_it}`)
- `public/styles/basemap-nl.json` - Dutch (uses `{name_nl}`)
- `public/styles/basemap-ru.json` - Russian (uses `{name_ru}`)

The map automatically reloads with the appropriate language style when the user changes the language. For languages without a specific translation file (e.g., Chinese), the default `basemap.json` is used as a fallback. Each style file includes:
- Base map layers from PMTiles vector tiles
- Custom styling for roads, water, landuse, etc.
- Sprite and glyph configurations
- Language-specific name fields

The country borders, overlanding data, and border posts are loaded from a separate PMTiles source (`country-borders.pmtiles`) and layered on top of the base map.

**To add a new language:**
```bash
cat public/styles/basemap.json | sed 's/{name}/{name_LANG}/g' > public/styles/basemap-LANG.json
```
Replace `LANG` with your language code (e.g., `it` for Italian).

### Common Installation Warnings

When running `npm install`, you may see deprecation warnings. These are from transitive dependencies (dependencies of your dependencies) and are safe to ignore:

```
npm warn deprecated eslint@8.57.1: This version is no longer supported
npm warn deprecated @humanwhocodes/config-array@0.13.0: Use @eslint/config-array instead
npm warn deprecated rimraf@3.0.2: Rimraf versions prior to v4 are no longer supported
npm warn deprecated glob@7.2.3: Glob versions prior to v9 are no longer supported
```

These warnings will be resolved when Next.js and eslint-config-next update their dependencies. The application will work perfectly fine with these warnings present.

### Troubleshooting

**Port already in use:**
```bash
# Kill process on port 3000
lsof -ti:3000 | xargs kill -9

# Or use a different port
PORT=3001 npm run dev
```

**Node version issues:**
```bash
# Check your Node version
node --version

# Should be 18.x or higher
# Use nvm to switch versions if needed
nvm use 18
```

**Module not found errors:**
```bash
# Clear node_modules and reinstall
rm -rf node_modules package-lock.json
npm install
```

**Build errors:**
```bash
# Clear Next.js cache
rm -rf .next
npm run build
```

## Features

- Interactive map with country overlanding difficulty ratings
- Border crossing status and information
- Border post locations and details
- Multi-language support
- Read-only interface for viewing data

## Documentation

For more detailed information, see the [docs](./docs) directory:
- [Full Documentation](./docs/README.md)
- [Changes Log](./docs/CHANGES.md)
- [Troubleshooting Guide](./docs/TROUBLESHOOTING.md)

## Contributing

Contributions are welcome! Please ensure your code follows the project's ESLint configuration and TypeScript standards.

## License

[Your License Here]


### Route segments

The map reads `https://overlanding.io/routes.pmtiles` (the `segments` layer)
by default. Its matching graph, track index and geometry companions are read
from `public/` by default. When
the exporter writes `routes.pmtiles` in the project root, `npm run dev` and
`npm run build` automatically copy a newer archive and its matching `.tracks.json`
and `.graph.json` companions into `public/`. The sync validates their checksums
and keeps a public archive that is newer than the root export. To bypass the
copy, export directly to `public/routes.pmtiles` with `--output`.

```sh
python3 scripts/create_network_pmtiles.py --input combined-segmented.json --output routes.pmtiles
npm run dev
```

PMTiles files are ignored by Git. Publish the archive at the default URL or set
`NEXT_PUBLIC_ROUTES_PMTILES_URL` at build time to an accessible archive URL;
deploy companions from the exact same export. With a custom archive URL,
companion URLs default to that URL plus their suffixes and can be overridden
individually. The server must support HTTP range requests and CORS when hosted on a
different origin. Land segments are white with a black outline; clicking a segment highlights it
in black, while selecting its whole track inverts its colors. Ferries and
shipping segments are blue, with dashed and dotted lines respectively; selected
ferry and shipping tracks have a black outline. Missing status appears as Unknown in the popup. The exporter includes
`is_open` when present in the source segment; the current archive has no segment
status values.
The routes and their legend switch are shown in Overlanding mode. The popup
uses the `.tracks.json` companion to zoom to a track and show its length, and
its tile metadata to highlight all of that track’s segments. Segment lengths
appear in the popup. The exporter generates the companion
from the original coordinates. Deploy it with its matching archive, or set
`NEXT_PUBLIC_ROUTES_TRACKS_URL` to its URL. The companion supplied for the
existing archive was reconstructed from zoom-12 and zoom-14 tiles, so its
bounds are approximate.


### Plan your overland trip

On the map, select **Plan your overland trip** in the navigation bar. Click within 50 pixels
of a segment to place a waypoint flag at the clicked location. Each click adds
another waypoint and the shortest connection from the previous one. The first
flag is green, the last red, and intermediate flags white. The second waypoint
establishes travel direction. The first and last segments stop at the points
closest to the corresponding flags; their displayed and saved distances use
only the portions travelled. A route with a single flag has zero distance until
another flag is added.

Drag a flag to recalculate its neighboring connections, or drag the red route
to insert a waypoint. Other route legs retain their existing segments.
Right-click a flag to remove it. Invalid drops leave the saved route intact.
Drag elsewhere or hold Shift to pan over the route; scroll to zoom.

The side panel lists the ordered waypoints and segments, their lengths, and the
total distance. It lets you delete waypoints, trim the first or last segment,
and select, create, rename or delete routes. Trimming moves the endpoint flag
to the new end. Undo reverses each completed edit; a drag is one undo action.
Routes, waypoint coordinates and total distances are saved in the browser's
local storage on this device. Undo history lasts for the current page session.
Leaving trip planning restores the previous map mode and camera view.
The **My trips** checkbox in the title bar controls saved trip visibility.
Outside planning mode, click a saved trip on the map to open its details in
the right-hand sidebar. This read-only view lists its segments and border posts
with the same country and transport tiles as planning mode, but no waypoints,
route editing, or deletion controls. Country and border-post names open their
usual detail panels.

The tool strip above the map contains Undo and two country filters. Both start
on: **Unsafe countries** excludes unsafe and forbidden countries (overlanding
statuses 1 and 0), and **Restricted access countries** excludes status 2. Turning
a switch off allows that category. The filters apply to waypoint anchors and
all connecting segments, including every associated country on multi-country
segments. Countryless sections remain available.

Clicking an excluded segment opens a localized confirmation. Allowing crossing
turns off the corresponding filter and retries the click; cancelling keeps the
trip unchanged. Changing filters recalculates the active trip. If no compliant
route exists, the saved trip is preserved, its route line is hidden, and the
panel explains the conflict. Filter settings reset to both exclusions on when
the page is reloaded.

Consecutive land segments in the same country share one tile with their
cumulative distance. Tiles show localized country names in overlanding-status
colors and a carnet icon where required; hover for the status. Ferry and shipping
tiles show their route name instead of country badges, with the mode prefix
removed. Ferries have a ferry icon. Shipping has an airplane icon and omits its
distance. Select a tile to highlight its segments on the map. Border posts at
route transitions appear between tiles with their crossing status. Select a
country or border-post name to open its usual details; select elsewhere on a
route tile to highlight its segments. Waypoints remain listed inside their
country or transport tile.

The planner treats segments as traversable in both directions because the
source tracks do not specify one-way restrictions. Shortest-path searches count
ferries at twice their physical distance to prefer land alternatives; displayed
and saved distances retain their actual lengths. Shipping has no extra penalty.
The PMTiles exporter writes
a `.graph.json` companion matching the archive; deploy it with the archive and
`.tracks.json`, or configure `NEXT_PUBLIC_ROUTES_GRAPH_URL`. Disconnected parts of the graph cannot be connected by the planner.
The graph includes segment endpoint coordinates for flag placement on older
saved routes and endpoint trimming. Older routes retain their existing path;
their first and last segments become their initial waypoint anchors.
