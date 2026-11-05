import type { SupportedLanguage } from './i18n'

export interface CompassLabels {
  mapLayers: string
  closePanel: string
  tripDetails: string
  segmentsCrossings: string
  tripOverview: string
  journeyBreakdown: string
  totalDistance: string
  countries: string
  ferryCrossing: string
  ferryCrossings: string
  borderPosts: string
  readOnly: string
  readOnlyHint: string
  showRoutes: string
  viewCrossingDetails: string
  entryInformation: string
  mapSelection: string
  savedTrip: string
  inspectHint: string
}

const labels: Record<SupportedLanguage, CompassLabels> = {
  en: {
    mapLayers: 'Map layers',
    closePanel: 'Close',
    tripDetails: 'Trip details',
    segmentsCrossings: 'Segments & crossings',
    tripOverview: 'Trip overview',
    journeyBreakdown: 'JOURNEY BREAKDOWN',
    totalDistance: 'Total distance',
    countries: 'Countries',
    ferryCrossing: 'Ferry crossing',
    ferryCrossings: 'Ferry crossings',
    borderPosts: 'Border posts',
    readOnly: 'Read only',
    readOnlyHint: 'Saved trip preview. Editing is disabled in this view.',
    showRoutes: 'Show routes',
    viewCrossingDetails: 'View crossing details',
    entryInformation: 'Entry information',
    mapSelection: 'MAP SELECTION',
    savedTrip: 'Saved trip',
    inspectHint: 'Click a country or border to inspect details.'
  },
  fr: {
    mapLayers: 'Couches de la carte',
    closePanel: 'Fermer',
    tripDetails: 'Détails du voyage',
    segmentsCrossings: 'Segments et passages',
    tripOverview: 'Aperçu du voyage',
    journeyBreakdown: 'ÉTAPES DU VOYAGE',
    totalDistance: 'Distance totale',
    countries: 'Pays',
    ferryCrossing: 'Traversée en ferry',
    ferryCrossings: 'Traversées en ferry',
    borderPosts: 'Postes frontières',
    readOnly: 'Lecture seule',
    readOnlyHint: 'Aperçu du voyage enregistré. La modification est désactivée dans cette vue.',
    showRoutes: 'Afficher les itinéraires',
    viewCrossingDetails: 'Voir les détails du passage',
    entryInformation: "Informations d'entrée",
    mapSelection: 'SÉLECTION SUR LA CARTE',
    savedTrip: 'Voyage enregistré',
    inspectHint: 'Cliquez sur un pays ou une frontière pour voir les détails.'
  },
  de: {
    mapLayers: 'Kartenebenen',
    closePanel: 'Schließen',
    tripDetails: 'Reisedetails',
    segmentsCrossings: 'Abschnitte & Übergänge',
    tripOverview: 'Reiseübersicht',
    journeyBreakdown: 'REISEABSCHNITTE',
    totalDistance: 'Gesamtstrecke',
    countries: 'Länder',
    ferryCrossing: 'Fährüberfahrt',
    ferryCrossings: 'Fährüberfahrten',
    borderPosts: 'Grenzübergänge',
    readOnly: 'Schreibgeschützt',
    readOnlyHint: 'Vorschau der gespeicherten Reise. Die Bearbeitung ist in dieser Ansicht deaktiviert.',
    showRoutes: 'Routen anzeigen',
    viewCrossingDetails: 'Übergangsdetails anzeigen',
    entryInformation: 'Einreiseinformationen',
    mapSelection: 'KARTENAUSWAHL',
    savedTrip: 'Gespeicherte Reise',
    inspectHint: 'Klicken Sie auf ein Land oder eine Grenze, um Details anzuzeigen.'
  },
  es: {
    mapLayers: 'Capas del mapa',
    closePanel: 'Cerrar',
    tripDetails: 'Detalles del viaje',
    segmentsCrossings: 'Tramos y cruces',
    tripOverview: 'Resumen del viaje',
    journeyBreakdown: 'ETAPAS DEL VIAJE',
    totalDistance: 'Distancia total',
    countries: 'Países',
    ferryCrossing: 'Cruce en ferry',
    ferryCrossings: 'Cruces en ferry',
    borderPosts: 'Cruces fronterizos',
    readOnly: 'Solo lectura',
    readOnlyHint: 'Vista previa del viaje guardado. La edición está desactivada en esta vista.',
    showRoutes: 'Mostrar rutas',
    viewCrossingDetails: 'Ver detalles del cruce',
    entryInformation: 'Información de entrada',
    mapSelection: 'SELECCIÓN DEL MAPA',
    savedTrip: 'Viaje guardado',
    inspectHint: 'Haz clic en un país o una frontera para ver los detalles.'
  },
  it: {
    mapLayers: 'Livelli della mappa',
    closePanel: 'Chiudi',
    tripDetails: 'Dettagli del viaggio',
    segmentsCrossings: 'Tratti e valichi',
    tripOverview: 'Panoramica del viaggio',
    journeyBreakdown: 'TAPPE DEL VIAGGIO',
    totalDistance: 'Distanza totale',
    countries: 'Paesi',
    ferryCrossing: 'Traversata in traghetto',
    ferryCrossings: 'Traversate in traghetto',
    borderPosts: 'Valichi di frontiera',
    readOnly: 'Sola lettura',
    readOnlyHint: 'Anteprima del viaggio salvato. La modifica è disattivata in questa vista.',
    showRoutes: 'Mostra percorsi',
    viewCrossingDetails: 'Vedi dettagli del valico',
    entryInformation: "Informazioni d'ingresso",
    mapSelection: 'SELEZIONE SULLA MAPPA',
    savedTrip: 'Viaggio salvato',
    inspectHint: 'Fai clic su un paese o un confine per vedere i dettagli.'
  },
  nl: {
    mapLayers: 'Kaartlagen',
    closePanel: 'Sluiten',
    tripDetails: 'Reisdetails',
    segmentsCrossings: 'Segmenten & overgangen',
    tripOverview: 'Reisoverzicht',
    journeyBreakdown: 'REISETAPPES',
    totalDistance: 'Totale afstand',
    countries: 'Landen',
    ferryCrossing: 'Veerovertocht',
    ferryCrossings: 'Veerovertochten',
    borderPosts: 'Grensovergangen',
    readOnly: 'Alleen lezen',
    readOnlyHint: 'Voorbeeld van de opgeslagen reis. Bewerken is uitgeschakeld in deze weergave.',
    showRoutes: 'Routes tonen',
    viewCrossingDetails: 'Details van de overgang bekijken',
    entryInformation: 'Toegangsinformatie',
    mapSelection: 'KAARTSELECTIE',
    savedTrip: 'Opgeslagen reis',
    inspectHint: 'Klik op een land of grens om details te bekijken.'
  },
  ru: {
    mapLayers: 'Слои карты',
    closePanel: 'Закрыть',
    tripDetails: 'Сведения о поездке',
    segmentsCrossings: 'Участки и переходы',
    tripOverview: 'Обзор поездки',
    journeyBreakdown: 'ЭТАПЫ ПОЕЗДКИ',
    totalDistance: 'Общее расстояние',
    countries: 'Страны',
    ferryCrossing: 'Паромная переправа',
    ferryCrossings: 'Паромные переправы',
    borderPosts: 'Пограничные переходы',
    readOnly: 'Только чтение',
    readOnlyHint: 'Просмотр сохранённой поездки. Редактирование в этом режиме отключено.',
    showRoutes: 'Показать маршруты',
    viewCrossingDetails: 'Сведения о переходе',
    entryInformation: 'Информация о въезде',
    mapSelection: 'ВЫБОР НА КАРТЕ',
    savedTrip: 'Сохранённая поездка',
    inspectHint: 'Нажмите на страну или границу, чтобы просмотреть сведения.'
  }
}

export function compassLabels(language: SupportedLanguage): CompassLabels {
  return labels[language]
}
