import { BarChart, LineChart, PieChart } from 'echarts/charts';
import { GridComponent, LegendComponent, TooltipComponent } from 'echarts/components';
import * as echarts from 'echarts/core';
import { CanvasRenderer } from 'echarts/renderers';

// Регистрируем строго необходимые модули Apache ECharts (tree-shaken, ADR-0058).
// Выделение в отдельный модуль для dynamic import() гарантирует, что бандлер
// вырезает неиспользуемые типы графиков и при этом не тянет ECharts в `home-route`.
echarts.use([
  BarChart,
  LineChart,
  PieChart,
  GridComponent,
  TooltipComponent,
  LegendComponent,
  CanvasRenderer,
]);

export { echarts };
