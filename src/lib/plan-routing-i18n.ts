import type { SupportedLanguage } from './i18n'
import type { BlockedCountryReason } from './routing-restrictions'

interface RoutingLabels {
  geometryLoading: string; geometryUnavailable: string; tools: string; unsafe: string; restricted: string; excluded: string; allowed: string
  unsafeHint: string; restrictedHint: string; closedBorders: string; closedBordersHint: string; blockedTitle: string
  messages: Record<BlockedCountryReason, string>
  allowCrossing: string; keepExcluded: string; conflict: string; noConnection: string; staleRoutes: string
}

const labels: Record<SupportedLanguage, RoutingLabels> = {
  en: {
    geometryLoading: "Loading route geometry…", geometryUnavailable: "Route geometry is unavailable. Regenerate and deploy the route archive with its geometry file.",
    closedBorders: 'Exclude closed and bilateral', closedBordersHint: 'When on, routes cannot cross closed or bilateral border posts or use closed or bilateral segments.',
    tools: 'Trip planning tools', unsafe: 'Unsafe countries', restricted: 'Restricted access countries', excluded: 'Excluded', allowed: 'Allowed',
    unsafeHint: 'When on, avoid unsafe countries and countries where overland access is forbidden.', restrictedHint: 'When on, avoid countries with restricted overland access.', blockedTitle: 'Country excluded from routing',
    messages: {
      unsafe: 'This waypoint is in an unsafe country. Allow routes through unsafe and forbidden countries?',
      forbidden: 'This waypoint is in a country where overland access is forbidden. Allow routes through unsafe and forbidden countries?',
      restricted: 'This waypoint is in a country with restricted access. Allow routes through restricted access countries?'
    },
    allowCrossing: 'Allow crossing', keepExcluded: 'Keep excluded', conflict: 'No route meets these filters. Change the waypoints or the filters.', noConnection: 'No connection was found with the current filters.', staleRoutes: 'These saved routes no longer match the route network and could not be recalculated:'
  },
  fr: {
    geometryLoading: "Chargement du tracé…", geometryUnavailable: "Le tracé est indisponible. Régénérez et déployez l’archive et son fichier de géométrie.",
    closedBorders: 'Exclure fermés et bilatéraux', closedBordersHint: 'Activé : les itinéraires ne passent ni par les postes-frontières ni par les tronçons fermés ou bilatéraux.',
    tools: 'Outils de planification', unsafe: 'Pays dangereux', restricted: 'Pays à accès restreint', excluded: 'Exclus', allowed: 'Autorisés',
    unsafeHint: 'Activé : éviter les pays dangereux ou interdits aux voyageurs en véhicule.', restrictedHint: 'Activé : éviter les pays à accès restreint.', blockedTitle: 'Pays exclu du calcul',
    messages: {
      unsafe: 'Cette étape se trouve dans un pays dangereux. Autoriser les itinéraires traversant les pays dangereux ou interdits ?',
      forbidden: 'Cette étape se trouve dans un pays où l’accès en véhicule est interdit. Autoriser les itinéraires traversant les pays dangereux ou interdits ?',
      restricted: 'Cette étape se trouve dans un pays à accès restreint. Autoriser les itinéraires traversant les pays à accès restreint ?'
    },
    allowCrossing: 'Autoriser la traversée', keepExcluded: 'Garder exclus', conflict: 'Aucun itinéraire ne respecte ces filtres. Modifiez les étapes ou les filtres.', noConnection: 'Aucune liaison trouvée avec les filtres actuels.', staleRoutes: 'Ces itinéraires enregistrés ne correspondent plus au réseau et n’ont pas pu être recalculés :'
  },
  de: {
    geometryLoading: "Routengeometrie wird geladen…", geometryUnavailable: "Die Routengeometrie ist nicht verfügbar. Erstellen und veröffentlichen Sie das Routenarchiv mit seiner Geometriedatei erneut.",
    closedBorders: 'Geschlossene und bilaterale ausschließen', closedBordersHint: 'Wenn aktiviert, werden geschlossene und bilaterale Grenzübergänge und Abschnitte vermieden.',
    tools: 'Reiseplanungswerkzeuge', unsafe: 'Unsichere Länder', restricted: 'Länder mit Zugangsbeschränkungen', excluded: 'Ausgeschlossen', allowed: 'Erlaubt',
    unsafeHint: 'Wenn aktiviert, unsichere Länder und Länder mit verbotenem Zugang auf dem Landweg vermeiden.', restrictedHint: 'Wenn aktiviert, Länder mit eingeschränktem Zugang vermeiden.', blockedTitle: 'Land von der Routenplanung ausgeschlossen',
    messages: {
      unsafe: 'Dieser Wegpunkt liegt in einem unsicheren Land. Routen durch unsichere Länder und Länder mit verbotenem Zugang erlauben?',
      forbidden: 'Dieser Wegpunkt liegt in einem Land, in dem der Zugang auf dem Landweg verboten ist. Routen durch unsichere Länder und Länder mit verbotenem Zugang erlauben?',
      restricted: 'Dieser Wegpunkt liegt in einem Land mit Zugangsbeschränkungen. Routen durch Länder mit eingeschränktem Zugang erlauben?'
    },
    allowCrossing: 'Durchquerung erlauben', keepExcluded: 'Ausgeschlossen lassen', conflict: 'Keine Route erfüllt diese Filter. Wegpunkte oder Filter ändern.', noConnection: 'Mit den aktuellen Filtern wurde keine Verbindung gefunden.', staleRoutes: 'Diese gespeicherten Routen passen nicht mehr zum Routennetz und konnten nicht neu berechnet werden:'
  },
  es: {
    geometryLoading: "Cargando el trazado…", geometryUnavailable: "El trazado no está disponible. Regenera y publica el archivo de rutas con su archivo de geometría.",
    closedBorders: 'Excluir cerrados y bilaterales', closedBordersHint: 'Activado: las rutas no cruzan puestos fronterizos ni usan tramos cerrados o bilaterales.',
    tools: 'Herramientas de planificación', unsafe: 'Países inseguros', restricted: 'Países de acceso restringido', excluded: 'Excluidos', allowed: 'Permitidos',
    unsafeHint: 'Activado: evitar países inseguros y países donde el acceso terrestre está prohibido.', restrictedHint: 'Activado: evitar países con acceso terrestre restringido.', blockedTitle: 'País excluido del cálculo',
    messages: {
      unsafe: 'Este punto está en un país inseguro. ¿Permitir rutas por países inseguros o de acceso prohibido?',
      forbidden: 'Este punto está en un país donde el acceso terrestre está prohibido. ¿Permitir rutas por países inseguros o de acceso prohibido?',
      restricted: 'Este punto está en un país de acceso restringido. ¿Permitir rutas por países de acceso restringido?'
    },
    allowCrossing: 'Permitir el paso', keepExcluded: 'Mantener excluidos', conflict: 'Ninguna ruta cumple estos filtros. Cambia los puntos de paso o los filtros.', noConnection: 'No se encontró una conexión con los filtros actuales.', staleRoutes: 'Estas rutas guardadas ya no coinciden con la red de rutas y no se pudieron recalcular:'
  },
  it: {
    geometryLoading: "Caricamento del tracciato…", geometryUnavailable: "Il tracciato non è disponibile. Rigenera e pubblica l’archivio dei percorsi con il relativo file di geometria.",
    closedBorders: 'Escludi chiusi e bilaterali', closedBordersHint: 'Attivo: i percorsi non attraversano valichi di frontiera né usano tratti chiusi o bilaterali.',
    tools: 'Strumenti di pianificazione', unsafe: 'Paesi non sicuri', restricted: 'Paesi ad accesso limitato', excluded: 'Esclusi', allowed: 'Consentiti',
    unsafeHint: 'Attivo: evitare paesi non sicuri e paesi con accesso via terra vietato.', restrictedHint: 'Attivo: evitare paesi con accesso via terra limitato.', blockedTitle: 'Paese escluso dal calcolo',
    messages: {
      unsafe: 'Questa tappa si trova in un paese non sicuro. Consentire percorsi attraverso paesi non sicuri o ad accesso vietato?',
      forbidden: 'Questa tappa si trova in un paese dove l’accesso via terra è vietato. Consentire percorsi attraverso paesi non sicuri o ad accesso vietato?',
      restricted: 'Questa tappa si trova in un paese ad accesso limitato. Consentire percorsi attraverso paesi ad accesso limitato?'
    },
    allowCrossing: 'Consenti il passaggio', keepExcluded: 'Mantieni esclusi', conflict: 'Nessun percorso rispetta questi filtri. Modifica le tappe o i filtri.', noConnection: 'Nessun collegamento trovato con i filtri attuali.', staleRoutes: 'Questi percorsi salvati non corrispondono più alla rete e non è stato possibile ricalcolarli:'
  },
  nl: {
    geometryLoading: "Routegeometrie laden…", geometryUnavailable: "De routegeometrie is niet beschikbaar. Genereer en publiceer het routearchief met het geometriebestand opnieuw.",
    closedBorders: 'Gesloten en bilaterale uitsluiten', closedBordersHint: 'Aan: routes gaan niet langs gesloten of bilaterale grensposten en gebruiken geen gesloten of bilaterale segmenten.',
    tools: 'Reisplanning', unsafe: 'Onveilige landen', restricted: 'Landen met beperkte toegang', excluded: 'Uitgesloten', allowed: 'Toegestaan',
    unsafeHint: 'Aan: vermijd onveilige landen en landen waar toegang over land verboden is.', restrictedHint: 'Aan: vermijd landen met beperkte toegang over land.', blockedTitle: 'Land uitgesloten van routeberekening',
    messages: {
      unsafe: 'Dit routepunt ligt in een onveilig land. Routes door onveilige en verboden landen toestaan?',
      forbidden: 'Dit routepunt ligt in een land waar toegang over land verboden is. Routes door onveilige en verboden landen toestaan?',
      restricted: 'Dit routepunt ligt in een land met beperkte toegang. Routes door landen met beperkte toegang toestaan?'
    },
    allowCrossing: 'Doorgang toestaan', keepExcluded: 'Uitgesloten houden', conflict: 'Geen route voldoet aan deze filters. Wijzig de routepunten of filters.', noConnection: 'Geen verbinding gevonden met de huidige filters.', staleRoutes: 'Deze opgeslagen routes passen niet meer bij het routenetwerk en konden niet opnieuw worden berekend:'
  },
  ru: {
    geometryLoading: "Загрузка геометрии маршрута…", geometryUnavailable: "Геометрия маршрута недоступна. Создайте и опубликуйте архив маршрутов вместе с файлом геометрии.",
    closedBorders: 'Исключить закрытые и двусторонние', closedBordersHint: 'При включении маршруты не проходят через закрытые или двусторонние пограничные пункты и не используют закрытые или двусторонние участки.',
    tools: 'Инструменты планирования', unsafe: 'Небезопасные страны', restricted: 'Страны с ограниченным доступом', excluded: 'Исключены', allowed: 'Разрешены',
    unsafeHint: 'Включено: избегать небезопасных стран и стран, где въезд по суше запрещён.', restrictedHint: 'Включено: избегать стран с ограниченным доступом по суше.', blockedTitle: 'Страна исключена из расчёта',
    messages: {
      unsafe: 'Эта точка находится в небезопасной стране. Разрешить маршруты через небезопасные страны и страны с запрещённым въездом?',
      forbidden: 'Эта точка находится в стране, где въезд по суше запрещён. Разрешить маршруты через небезопасные страны и страны с запрещённым въездом?',
      restricted: 'Эта точка находится в стране с ограниченным доступом. Разрешить маршруты через страны с ограниченным доступом?'
    },
    allowCrossing: 'Разрешить проезд', keepExcluded: 'Оставить исключёнными', conflict: 'Нет маршрута, соответствующего фильтрам. Измените точки или фильтры.', noConnection: 'С текущими фильтрами соединение не найдено.', staleRoutes: 'Эти сохранённые маршруты больше не соответствуют сети и не могут быть пересчитаны:'
  }
}

export function planRoutingLabels(language: SupportedLanguage): RoutingLabels { return labels[language] || labels.en }
