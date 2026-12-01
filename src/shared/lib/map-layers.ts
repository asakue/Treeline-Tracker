import L from 'leaflet';

export interface MapLayerConfig {
  id: string;
  name: string;
  shortName: string;
  description: string;
  url: string;
  attribution: string;
  maxZoom: number;
  subdomains?: string[];
  isTopographic?: boolean;
}

export const MAP_LAYERS: Record<string, MapLayerConfig> = {
  opentopomap: {
    id: 'opentopomap',
    name: 'OpenTopoMap (Рельеф DEM)',
    shortName: 'Топо DEM',
    description:
      'Топографическая карта с изолиниями высот, отмывкой рельефа SRTM, вершинами и горными тропами',
    url: 'https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png',
    attribution:
      'Карта: &copy; <a href="https://opentopomap.org">OpenTopoMap</a> (<a href="https://creativecommons.org/licenses/by-sa/3.0/">CC-BY-SA</a>), Данные: &copy; <a href="https://openstreetmap.org/copyright">OSM</a>, SRTM',
    maxZoom: 17,
    subdomains: ['a', 'b', 'c'],
    isTopographic: true,
  },
  cyclosm: {
    id: 'cyclosm',
    name: 'CyclOSM (Тропы и укрытия)',
    shortName: 'Тропы',
    description:
      'Выделенные пешеходные тропы, сложность горных участков (sac_scale), приюты и источники воды',
    url: 'https://{s}.tile-cyclosm.openstreetmap.fr/cyclosm/{z}/{x}/{y}.png',
    attribution:
      '&copy; <a href="https://www.cyclosm.org">CyclOSM</a> | Данные: &copy; <a href="https://openstreetmap.org/copyright">OpenStreetMap</a>',
    maxZoom: 18,
    subdomains: ['a', 'b', 'c'],
    isTopographic: true,
  },
  osmStandard: {
    id: 'osmStandard',
    name: 'OpenStreetMap (Стандартная)',
    shortName: 'OSM',
    description: 'Базовая карта OpenStreetMap с дорожной сетью и населёнными пунктами',
    url: 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
    attribution: '&copy; <a href="https://openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    maxZoom: 19,
    subdomains: ['a', 'b', 'c'],
    isTopographic: false,
  },
  cartoDark: {
    id: 'cartoDark',
    name: 'Carto Dark (Ночной тактический)',
    shortName: 'Ночная',
    description: 'Контрастная тёмная подложка для ночных операций и экономии заряда OLED-экрана',
    url: 'https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png',
    attribution:
      '&copy; <a href="https://www.openstreetmap.org/copyright">OSM</a> &copy; <a href="https://carto.com/attributions">CARTO</a>',
    maxZoom: 19,
    subdomains: ['a', 'b', 'c', 'd'],
    isTopographic: false,
  },
};

export const createTileLayer = (layerId: keyof typeof MAP_LAYERS = 'opentopomap'): L.TileLayer => {
  const config = MAP_LAYERS[layerId] || MAP_LAYERS.opentopomap;
  return L.tileLayer(config.url, {
    attribution: config.attribution,
    maxZoom: config.maxZoom,
    subdomains: config.subdomains || ['a', 'b', 'c'],
    crossOrigin: true,
  });
};
