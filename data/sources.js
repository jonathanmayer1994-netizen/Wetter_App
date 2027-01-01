/**
 * BEST WEATHER — Datenquellen, Lizenzen und verwendete Software
 *
 * Grundlage der Seite „Datenquellen“. Die Namensnennungen folgen den Vorgaben der Anbieter; wer hier etwas
 * ändert, prüft auch privacy.html (Abschnitt 1.4) und die Zeilen am Rand der Karten.
 *
 * @typedef {{ name: string, url: string }} License
 * @typedef {object} Source
 * @property {string} name
 * @property {string} text wofür die App die Quelle nutzt
 * @property {string} [credit] vorgeschriebene Namensnennung
 * @property {License} [license]
 * @property {string} [url]
 * @property {{ title: string, lang?: string, lines?: string[], file?: string }} [more] aufklappbarer Zusatz
 */

const CC_BY = { name: 'CC BY 4.0', url: 'https://creativecommons.org/licenses/by/4.0/deed.de' };
const DWD = 'Datenbasis: Deutscher Wetterdienst';

/** @type {Array<{ id: string, icon: string, title: string, short: string, items: Source[] }>} */
export const SOURCE_GROUPS = [
  {
    id: 'weather', icon: '☀️', title: 'Vorhersage und Messwerte', short: 'Wetter',
    items: [
      { name: 'Open-Meteo', text: 'Vorhersage für zehn Tage, Werte alle 15 Minuten, Schneehöhe und der Vergleich dreier Wettermodelle, dazu ältere Läufe, aus denen die App für die Temperatur lernt. Open-Meteo bündelt unter anderem ICON (DWD), IFS und das KI-Modell AIFS (ECMWF), GFS (NOAA), AROME und ARPEGE (Météo-France), UKMO (Met Office), GEM (Environment and Climate Change Canada), MET Nordic (MET Norway) und ICON-CH (MeteoSchweiz).', credit: 'Weather data by Open-Meteo.com', license: CC_BY, url: 'https://open-meteo.com/' },
      { name: 'Deutscher Wetterdienst über Bright Sky', text: 'Messwerte deutscher Wetterstationen. Fällt Open-Meteo aus, kommt auch die Ersatzvorhersage (MOSMIX) von dort, aber nur in der Nähe einer Vorhersagestation. In CarPlay stammt die Vorhersage immer von diesen Stationen.', credit: DWD, license: CC_BY, url: 'https://brightsky.dev/' },
      { name: 'MET Norway', text: 'Weltweite Ersatzvorhersage für zwei bis drei Tage, wenn Open-Meteo und der Deutsche Wetterdienst nicht helfen.', credit: 'Data from MET Norway', license: CC_BY, url: 'https://www.met.no/en/free-meteorological-data' },
      { name: 'Iowa Environmental Mesonet', text: 'Wettermeldungen der Flughäfen (METAR) außerhalb Deutschlands, Österreichs und der Schweiz, als Messwert und zum Anpassen der Temperatur.', credit: 'Iowa Environmental Mesonet, Iowa State University', url: 'https://mesonet.agron.iastate.edu/' },
      { name: 'GeoSphere Austria', text: 'Messwerte österreichischer Wetterstationen (TAWES).', credit: 'GeoSphere Austria', license: CC_BY, url: 'https://data.hub.geosphere.at/' },
      { name: 'MeteoSchweiz', text: 'Messwerte und gemessene Schneehöhen in der Schweiz.', credit: 'Quelle: MeteoSchweiz', url: 'https://www.meteoschweiz.admin.ch/' },
      { name: 'Lawinenwarndienste der Euregio', text: 'Messwerte der Bergstationen in Tirol, Südtirol und dem Trentino. Den Betreiber nennt die App bei der Messung.', credit: 'Lawinen.report', license: CC_BY, url: 'https://lawinen.report/weather/measurements' }
    ]
  },
  {
    id: 'warnings', icon: '⚠️', title: 'Amtliche Wetterwarnungen', short: 'Warnungen',
    items: [
      { name: 'Deutscher Wetterdienst', text: 'Warnungen für Gemeinden in Deutschland, Abruf über Bright Sky.', credit: DWD, license: CC_BY, url: 'https://www.dwd.de/warnungen' },
      { name: 'GeoSphere Austria', text: 'Warnungen für Gemeinden in Österreich. Sie gelten nur für besiedelte Gebiete und nicht für das Hochgebirge.', credit: 'GeoSphere Austria', license: CC_BY, url: 'https://warnungen.zamg.at/' },
      { name: 'MeteoAlarm', text: 'Warnungen der nationalen Wetterdienste für die Schweiz, Italien, Frankreich und Slowenien, nur in der iOS-App. Ausgabezeit und Herausgeber stehen bei jeder Warnung. Zwischen dieser App und meteoalarm.org sind Verzögerungen möglich, maßgeblich ist meteoalarm.org.', credit: 'EUMETNET, MeteoAlarm', url: 'https://www.meteoalarm.org/' },
      { name: 'National Weather Service', text: 'Warnungen für die USA.', credit: 'NOAA / NWS, gemeinfrei', url: 'https://www.weather.gov/' },
      { name: 'Environment and Climate Change Canada', text: 'Warnungen für Kanada.', credit: 'Data Source: Environment and Climate Change Canada', url: 'https://weather.gc.ca/' },
      { name: 'Natural Earth', text: 'Vereinfachte Landes- und Regionsgrenzen, um einem Ort den zuständigen Warndienst zuzuordnen. Für andere Länder verlinkt die App nur den Wetterdienst.', credit: 'gemeinfrei', url: 'https://www.naturalearthdata.com/' }
    ]
  },
  {
    id: 'radar', icon: '📡', title: 'Radar und Gewitter', short: 'Radar',
    items: [
      { name: 'DWD-Radarkomposit RV', text: 'Gemessener Niederschlag im 1-km-Raster alle 5 Minuten und Kurzfristvorhersage bis 2 Stunden, für Deutschland und angrenzende Gebiete. Es bestimmt auf der Karte, in der Hauptkarte und auf Touren den Regen der nächsten Stunden. Abruf über Bright Sky.', credit: DWD, license: CC_BY, url: 'https://www.dwd.de/opendata' },
      { name: 'Karte bis 48 Stunden, Deutschland und Nachbarn', text: 'Niederschlag im 2-km-Raster, je halbe Stunde ein Bild: bis etwa 26 Stunden aus ICON-D2-RUC, danach aus ICON-D2. Ein eigener Ablauf bringt die Dateien stündlich in eine Form, die die App lesen kann, und rundet die Mengen dabei um höchstens 9 %. Er vergleicht sie täglich mit rund 1300 Regenmessern. Zeigt das Modell über Wochen nachweislich zu starken oder zu schwachen Regen, passt er die Stärke an. Fällt er aus, zeigt die Karte Stundenwerte aus 20 Modellläufen. Aus ihnen stammt auch die Angabe, wie viele Läufe an einem Punkt Regen zeigen. Das ist eine Vorhersage und keine Messung.', credit: DWD, license: CC_BY, url: 'https://www.dwd.de/copyright' },
      { name: 'Karte bis 48 Stunden, Europa', text: 'Stündlicher Niederschlag im 7-km-Raster aus ICON-EU. Es füllt die Karte außerhalb des 2-km-Rasters. Das ist eine Vorhersage und keine Messung.', credit: DWD, license: CC_BY, url: 'https://www.dwd.de/copyright' },
      { name: 'Karte bis 48 Stunden, Alpenraum', text: 'Stündlicher Niederschlag im 1-km-Raster von GeoSphere Austria, von Norditalien bis Mitteldeutschland (43 bis 51,5° Nord, 5 bis 22,5° Ost). Die Karte benutzt ihn außerhalb des 2-km-Rasters des Deutschen Wetterdienstes und wenn dessen feine Läufe fehlen. Das ist eine Vorhersage und keine Messung.', credit: 'GeoSphere Austria', license: CC_BY, url: 'https://data.hub.geosphere.at/dataset/nwp-v2-1h-1km' },
      { name: 'Karte bis 48 Stunden, übrige Werte in Europa', text: 'Temperatur, Wind, Wolken, Luftdruck, Gewitterneigung und Schnee aus ICON-D2 für Deutschland und seine Nachbarn, sonst aus ICON-EU. Ein eigener Ablauf bildet dafür das Mittel der Modellzellen um jeden Kartenpunkt und rundet es, die Temperatur auf 0,2 °C. Zwischen den Punkten berechnet die App die Werte. Das ist eine Vorhersage und keine Messung.', credit: DWD, license: CC_BY, url: 'https://www.dwd.de/copyright' },
      { name: 'Karte bis 48 Stunden, übrige Gebiete', text: 'Stündliche Modellwerte an einem Raster von Punkten, dazwischen berechnet. Sie ersetzen auch in Europa die Werte des Deutschen Wetterdienstes, wenn diese ausfallen. Das ist eine Vorhersage und keine Messung.', credit: 'Open-Meteo', license: CC_BY, url: 'https://open-meteo.com/' },
      { name: 'Gewitterrisiko', text: 'Aus Wettercode und Gewitterenergie (CAPE) der Vorhersage berechnet. Die App zeigt keine gemessenen Blitze.', credit: 'Open-Meteo', license: CC_BY, url: 'https://open-meteo.com/' }
    ]
  },
  {
    id: 'snow', icon: '❄️', title: 'Schnee und Lawinen', short: 'Schnee und Lawinen',
    items: [
      { name: 'Lawinenwarndienste Bayern und Österreich', text: 'Amtliche Berichte der Lawinenwarndienste Bayern, Tirol, Vorarlberg, Salzburg, Kärnten, Steiermark, Oberösterreich und Niederösterreich. Den Herausgeber und den Link zum Original zeigt die App beim Bericht. Ohne gültigen Bericht nennt sie keine Gefahrenstufe.', credit: 'Lawinenwarndienste der Länder', license: CC_BY, url: 'https://www.avalanches.org/' },
      { name: 'Lawinen.report', text: 'Amtlicher Bericht für Tirol, Südtirol und das Trentino.', credit: 'Lawinenwarndienste der Euregio', license: CC_BY, url: 'https://lawinen.report/' },
      { name: 'AINEVA', text: 'Amtliche Berichte für Venetien, Friaul-Julisch Venetien, die Lombardei, das Piemont und das Aostatal. Die App verlinkt sie nur.', credit: 'nur Link', url: 'https://bollettini.aineva.it/' },
      { name: 'SLF Davos', text: 'Amtliches Lawinenbulletin für die Schweiz.', credit: 'WSL-Institut für Schnee- und Lawinenforschung SLF', license: CC_BY, url: 'https://www.slf.ch/' },
      { name: 'Varsom / NVE', text: 'Amtliche Lawinenwarnungen für Norwegen.', credit: 'Varsler fra Snøskredvarslingen i Norge og www.varsom.no', license: { name: 'NLOD', url: 'https://data.norge.no/nlod/no/2.0' }, url: 'https://www.varsom.no/' },
      { name: 'Weitere Länder', text: 'Für Frankreich, Slowenien, Schweden, Katalonien, die USA, Kanada und Neuseeland verlinkt die App den zuständigen Dienst. Sie ruft dort keine Daten ab und zeigt keine Gefahrenstufe.', credit: 'nur Link', url: 'https://www.avalanches.org/' },
      { name: 'EAWS-Regionen', text: 'Grenzen der Warnregionen.', credit: 'European Avalanche Warning Services', license: { name: 'CC0', url: 'https://creativecommons.org/publicdomain/zero/1.0/deed.de' }, url: 'https://regions.avalanches.org/' }
    ]
  },
  {
    id: 'air', icon: '🌿', title: 'Luft, Pollen und UV', short: 'Luft, Pollen und UV',
    items: [
      { name: 'Copernicus CAMS über Open-Meteo', text: 'Feinstaub, Ozon, Stickstoffdioxid und Pollen. Alle Werte sind Modellwerte und keine Messungen vor Ort. Pollen gibt es nur für Europa. Dort werden die Werte auf ganze Zahlen gerundet und für die weite Karte gemittelt.', credit: `Generated using Copernicus Atmosphere Monitoring Service information ${new Date().getFullYear()}`, license: CC_BY, url: 'https://atmosphere.copernicus.eu/' },
      { name: 'Europäische Umweltagentur', text: 'Stufen des Europäischen Luftqualitätsindex.', credit: 'EEA', url: 'https://www.eea.europa.eu/en/topics/in-depth/air-pollution' },
      { name: 'MeteoSchweiz', text: 'Belastungsstufen für Erlen-, Birken-, Gräser-, Beifuß- und Ambrosiapollen.', credit: 'Quelle: MeteoSchweiz', url: 'https://www.meteoschweiz.admin.ch/' },
      { name: 'WHO und Bundesamt für Strahlenschutz', text: 'Stufen des UV-Index und die Hinweise zum Sonnenschutz.', credit: 'WHO, BfS', url: 'https://www.bfs.de/DE/themen/opt/uv/uv-index/einfuehrung/einfuehrung_node.html' }
    ]
  },
  {
    id: 'maps', icon: '🗺️', title: 'Karten, Gelände und Orte', short: 'Karten und Orte',
    items: [
      { name: 'OpenStreetMap', text: 'Kartendaten für alle Karten. Auch die Beispieltouren Grünten, Ponten und Allgäu-Runde folgen Wegen aus OpenStreetMap.', credit: '© OpenStreetMap-Mitwirkende', license: { name: 'ODbL', url: 'https://opendatacommons.org/licenses/odbl/1-0/' }, url: 'https://www.openstreetmap.org/copyright' },
      { name: 'OpenFreeMap', text: 'Grundlage der Wetterkarte und der Tourenkarte im Schema von OpenMapTiles.', credit: 'OpenFreeMap © OpenMapTiles, Data from OpenStreetMap', url: 'https://openfreemap.org/' },
      {
        name: 'Terrain Tiles (AWS)', text: 'Geländehöhen für Schummerung, Höhenlinien, Hänge und Touren.', credit: 'Mapzen und die unten genannten Stellen', url: 'https://registry.opendata.aws/terrain-tiles/',
        more: {
          title: 'Alle Datenquellen der Geländehöhen', lang: 'en',
          lines: [
            'ArcticDEM terrain data: DEM(s) were created from DigitalGlobe, Inc., imagery and funded under National Science Foundation awards 1043681, 1559691, and 1542736',
            'Australia terrain data © Commonwealth of Australia (Geoscience Australia) 2017',
            'Austria terrain data © offene Daten Österreichs – Digitales Geländemodell (DGM) Österreich',
            'Canada terrain data contains information licensed under the Open Government Licence – Canada',
            'Europe terrain data produced using Copernicus data and information funded by the European Union – EU-DEM layers',
            'Global ETOPO1 terrain data: U.S. National Oceanic and Atmospheric Administration',
            'Mexico terrain data source: INEGI, Continental relief, 2016',
            'New Zealand terrain data Copyright 2011 Crown copyright (c) Land Information New Zealand and the New Zealand Government (All rights reserved)',
            'Norway terrain data © Kartverket',
            'United Kingdom terrain data © Environment Agency copyright and/or database right 2015. All rights reserved',
            'United States 3DEP (formerly NED) and global GMTED2010 and SRTM terrain data courtesy of the U.S. Geological Survey'
          ]
        }
      },
      { name: 'GeoNames', text: 'Ortsnamen, Koordinaten und Höhen der Ortssuche. Abruf über Open-Meteo.', credit: 'GeoNames', license: CC_BY, url: 'https://www.geonames.org/' },
      { name: 'Copernicus DEM über Open-Meteo', text: 'Höhe eines Orts, wenn die Suche keine nennt.', credit: 'Produced using Copernicus WorldDEM-90 © DLR e.V. 2010–2014 and © Airbus Defence and Space GmbH 2014–2018 provided under COPERNICUS by the European Union and ESA; all rights reserved', url: 'https://open-meteo.com/en/docs/elevation-api' },
      { name: 'BigDataCloud', text: 'Ortsname zu deinem GPS-Standort. Gesuchte Orte werden nicht übermittelt.', credit: 'BigDataCloud', url: 'https://www.bigdatacloud.com/' }
    ]
  },
  {
    id: 'own', icon: '🧮', title: 'Eigene Berechnungen', short: 'Berechnungen',
    items: [
      { name: 'Best Weather', text: 'Die an Messungen angepasste Temperatur, Werte in anderer Höhe, Schneefallgrenze und Schnee statt Regen darüber, Sonne am Hang, Gehzeiten, Tour-Check und die Texte berechnet die App selbst aus den Daten oben. Die Ergebnisse sind Schätzungen und keine amtlichen Angaben oder Warnungen. Die Wetterdaten werden dafür gerundet, zwischen Orten und Zeiten interpoliert oder kombiniert. Sie sind also gegenüber dem Original verändert, und kein Anbieter hat das geprüft oder empfohlen.' }
    ]
  },
  {
    id: 'software', icon: '📦', title: 'Verwendete Software', short: 'Software',
    items: [
      { name: 'Leaflet', text: 'Kartenbibliothek.', credit: '© 2010–2023 Volodymyr Agafonkin, © 2010–2011 CloudMade, BSD 2-Clause', url: 'https://leafletjs.com/' },
      {
        name: 'protomaps-leaflet', text: 'Zeichnet die helle und die dunkle Karte.', credit: '© Protomaps LLC und Mitwirkende, BSD 3-Clause', url: 'https://github.com/protomaps/protomaps-leaflet',
        more: { title: 'Alle Lizenztexte', lang: 'en', file: './vendor/LICENSES.txt' }
      }
    ]
  }
];
