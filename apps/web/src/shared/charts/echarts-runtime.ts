import { BarChart, LineChart, PieChart } from 'echarts/charts';
import { GridComponent, LegendComponent, TooltipComponent } from 'echarts/components';
import * as echarts from 'echarts/core';
import { CanvasRenderer } from 'echarts/renderers';

// Регистрируем строго необходимые модули Apache ECharts (tree-shaken, ADR-0058).
// Общий модуль для Главной (#1201) и аналитики «Хранилище» (#1238): вынесен в
// `shared/charts` (I6), чтобы не тянуть кросс-фичевых импортов и делить один
// ленивый чанк `echarts-runtime`.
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
