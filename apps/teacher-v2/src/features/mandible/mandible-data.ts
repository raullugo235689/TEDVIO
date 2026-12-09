import type { MandibleData } from './game-model';

export const MANDIBLE_DATA: MandibleData = {
  image: new URL('./assets/mandibula-4k.webp', import.meta.url).href,
  "width": 3840,
  "height": 3295,
  "views": [
    {
      "id": "anterior",
      "title": "Vista anterior",
      "crop": {
        "x": 425.406,
        "y": 70.891,
        "width": 1659.084,
        "height": 1460.349
      },
      "structures": [
        {
          "id": "anterior-cabeza",
          "label": "Cabeza de la mandíbula",
          "x": 833.796,
          "y": 172.973
        },
        {
          "id": "anterior-apofisis-condilar",
          "label": "Apófisis condilar",
          "x": 1582.511,
          "y": 181.48
        },
        {
          "id": "anterior-apofisis-coronoides",
          "label": "Apófisis coronoides",
          "x": 1582.511,
          "y": 345.947
        },
        {
          "id": "anterior-rama",
          "label": "Rama de la mandíbula",
          "x": 2013.589,
          "y": 606.824
        },
        {
          "id": "anterior-linea-oblicua",
          "label": "Línea oblicua",
          "x": 833.796,
          "y": 501.906
        },
        {
          "id": "anterior-porcion-alveolar",
          "label": "Porción alveolar de la mandíbula",
          "x": 550.192,
          "y": 989.634
        },
        {
          "id": "anterior-foramen-mentoniano",
          "label": "Foramen mentoniano",
          "x": 601.241,
          "y": 1222.156
        },
        {
          "id": "anterior-eminencias-alveolares",
          "label": "Eminencias alveolares",
          "x": 1744.165,
          "y": 1227.827
        },
        {
          "id": "anterior-cuerpo",
          "label": "Cuerpo de la mandíbula",
          "x": 1622.216,
          "y": 1420.65
        },
        {
          "id": "anterior-tuberculos-mentonianos",
          "label": "Tubérculos mentonianos",
          "x": 1196.809,
          "y": 1460.349
        }
      ]
    },
    {
      "id": "interna",
      "title": "Vista interna",
      "crop": {
        "x": 2149.719,
        "y": 907.401,
        "width": 1551.315,
        "height": 1729.733
      },
      "structures": [
        {
          "id": "interna-cabeza",
          "label": "Cabeza de la mandíbula",
          "x": 3459.97,
          "y": 983.963
        },
        {
          "id": "interna-apofisis-coronoides",
          "label": "Apófisis coronoides",
          "x": 3272.792,
          "y": 1250.512
        },
        {
          "id": "interna-foramen-mandibular",
          "label": "Foramen mandibular",
          "x": 3148.006,
          "y": 1437.664
        },
        {
          "id": "interna-espina-superior",
          "label": "Espina mentoniana superior",
          "x": 2736.78,
          "y": 1658.843
        },
        {
          "id": "interna-fosita-sublingual",
          "label": "Fosita sublingual",
          "x": 3037.4,
          "y": 1692.87
        },
        {
          "id": "interna-fosita-submandibular",
          "label": "Fosita submandibular",
          "x": 3386.233,
          "y": 2223.133
        },
        {
          "id": "interna-linea-milohioidea",
          "label": "Línea milohioidea",
          "x": 3113.973,
          "y": 2398.941
        },
        {
          "id": "interna-espina-inferior",
          "label": "Espina mentoniana inferior",
          "x": 2841.713,
          "y": 2566.244
        },
        {
          "id": "interna-fosa-digastrica",
          "label": "Fosa digástrica",
          "x": 2617.666,
          "y": 2393.27
        }
      ]
    },
    {
      "id": "oblicua",
      "title": "Vista oblicua",
      "crop": {
        "x": 496.307,
        "y": 1743.911,
        "width": 1744.165,
        "height": 1531.239
      },
      "structures": [
        {
          "id": "oblicua-apofisis-coronoides",
          "label": "Apófisis coronoides",
          "x": 1029.483,
          "y": 1979.269
        },
        {
          "id": "oblicua-escotadura",
          "label": "Escotadura mandibular",
          "x": 1304.579,
          "y": 1857.336
        },
        {
          "id": "oblicua-cabeza",
          "label": "Cabeza de la mandíbula",
          "x": 1727.149,
          "y": 1820.473
        },
        {
          "id": "oblicua-fosa-pterigoidea",
          "label": "Fosa pterigoidea",
          "x": 1727.149,
          "y": 1979.269
        },
        {
          "id": "oblicua-apofisis-condilar",
          "label": "Apófisis condilar",
          "x": 1727.149,
          "y": 2140.899
        },
        {
          "id": "oblicua-foramen-mandibular",
          "label": "Foramen mandibular",
          "x": 1029.483,
          "y": 2231.639
        },
        {
          "id": "oblicua-surco-milohioideo",
          "label": "Surco milohioideo",
          "x": 581.388,
          "y": 2345.065
        },
        {
          "id": "oblicua-porcion-alveolar",
          "label": "Porción alveolar de la mandíbula",
          "x": 581.388,
          "y": 2841.299
        },
        {
          "id": "oblicua-protuberancia",
          "label": "Protuberancia mentoniana",
          "x": 578.552,
          "y": 3048.3
        },
        {
          "id": "oblicua-foramen-mentoniano",
          "label": "Foramen mentoniano",
          "x": 975.598,
          "y": 3190.082
        },
        {
          "id": "oblicua-linea-oblicua",
          "label": "Línea oblicua",
          "x": 1477.578,
          "y": 3190.082
        },
        {
          "id": "oblicua-angulo",
          "label": "Ángulo de la mandíbula",
          "x": 1843.427,
          "y": 3036.958
        },
        {
          "id": "oblicua-rama",
          "label": "Rama de la mandíbula",
          "x": 2146.883,
          "y": 2637.134
        }
      ]
    }
  ]
};
