// Copyright (c) 2026 Doug Trier / Trier OS. All Rights Reserved.

import type { MouseEvent, ReactNode } from 'react';
import type { ModelRecord } from '../types/models';
import {
  costTierClass,
  formatContextTokens,
  getModelUseCaseBadges,
  getModelRouteInfo,
} from '../lib/modelUtils';
import ModelRouteBadge from './ModelRouteBadge';
import './ModelListTable.css';

export type ModelListColumnKey =
  | 'model'
  | 'route'
  | 'context'
  | 'cost'
  | 'latency'
  | 'bestFor'
  | 'test'
  | 'active';

export type ModelListSortDirection = 'asc' | 'desc';

export interface ModelListBadge {
  key?: string;
  icon?: ReactNode;
  label?: ReactNode;
  title?: string;
  className?: string;
}

export interface ModelListLabels {
  model?: string;
  route?: string;
  context?: string;
  cost?: string;
  latency?: string;
  bestFor?: string;
  test?: string;
  active?: string;
  testOk?: string;
  testFail?: string;
  testRunning?: string;
  activeOn?: string;
  activeOff?: string;
}

interface ModelListTableProps {
  models: ModelRecord[];
  columns?: ModelListColumnKey[];
  columnWidths?: string[];
  labels?: ModelListLabels;
  activeIds?: Set<string>;
  isActive?: (model: ModelRecord) => boolean;
  isDisabled?: (model: ModelRecord) => boolean;
  onRowClick?: (model: ModelRecord) => void;
  renderModelBadges?: (model: ModelRecord) => ReactNode;
  renderBestFor?: (model: ModelRecord) => ReactNode;
  getBestForBadges?: (model: ModelRecord) => ModelListBadge[];
  getTestStatus?: (model: ModelRecord) => string | undefined;
  onTestModel?: (model: ModelRecord, event: MouseEvent<HTMLButtonElement>) => void;
  testButtonTitle?: string;
  sortColumn?: ModelListColumnKey;
  sortDirection?: ModelListSortDirection;
  sortableColumns?: ModelListColumnKey[];
  onSort?: (column: ModelListColumnKey) => void;
  className?: string;
  tableClassName?: string;
  rowClassName?: (model: ModelRecord) => string;
  displayMode?: 'compact' | 'full';
}

const DEFAULT_COLUMNS: ModelListColumnKey[] = [
  'model',
  'route',
  'context',
  'cost',
  'latency',
  'bestFor',
  'test',
  'active',
];

const DEFAULT_LABELS: Required<ModelListLabels> = {
  model: 'Model',
  route: 'Route',
  context: 'Context',
  cost: 'Cost /1M tok',
  latency: 'Latency',
  bestFor: 'Best For',
  test: 'Test',
  active: 'Active',
  testOk: 'OK',
  testFail: 'Fail',
  testRunning: '...',
  activeOn: 'On',
  activeOff: 'Off',
};

const DEFAULT_WIDTHS: Record<ModelListColumnKey, string> = {
  model: '28%',
  route: '9%',
  context: '9%',
  cost: '11%',
  latency: '9%',
  bestFor: '9%',
  test: '12%',
  active: '9%',
};

const ALIGN_CLASS: Partial<Record<ModelListColumnKey, string>> = {
  route: 'chat-online-th--c',
  context: 'chat-online-th--r',
  cost: 'chat-online-th--c',
  latency: 'chat-online-th--r',
  bestFor: 'chat-online-th--c',
  test: 'chat-online-th--c',
  active: 'chat-online-th--c',
};

function sortIndicator(
  column: ModelListColumnKey,
  sortColumn: ModelListColumnKey | undefined,
  sortDirection: ModelListSortDirection | undefined,
): string {
  if (!sortColumn) return ' <>';
  if (sortColumn !== column) return ' <>';
  return sortDirection === 'desc' ? ' v' : ' ^';
}

function costLabel(model: ModelRecord): string {
  if (getModelRouteInfo(model).route === 'local') return 'Free';
  if (model.input_cost_per_mtok != null) return `$${model.input_cost_per_mtok.toFixed(2)}`;
  return model.cost_tier || '?';
}

function costTitle(model: ModelRecord): string {
  if (getModelRouteInfo(model).route === 'local') return 'Runs locally - no token cost';
  if (model.input_cost_per_mtok != null) {
    return `$${model.input_cost_per_mtok}/1M in - $${model.output_cost_per_mtok ?? '?'}/1M out`;
  }
  return model.cost_tier || 'Unknown cost';
}

function modelCostClass(model: ModelRecord): string {
  if (getModelRouteInfo(model).route === 'local') return costTierClass('free');
  return costTierClass(model.cost_tier);
}

function latencyLabel(model: ModelRecord): string {
  return model.last_latency_ms == null ? '-' : `${model.last_latency_ms}ms`;
}

function renderBadgeList(badges: ModelListBadge[] | undefined): ReactNode {
  if (!badges || badges.length === 0) {
    return <span className="chat-routing-badge-none">-</span>;
  }

  return badges.map((badge) => (
    <span
      key={badge.key ?? String(badge.label ?? badge.title ?? badge.icon)}
      className={`chat-routing-badge${badge.className ? ` ${badge.className}` : ''}`}
      title={badge.title}
    >
      {badge.icon ?? badge.label}
    </span>
  ));
}

interface ModelListRowProps {
  model: ModelRecord;
  columns: ModelListColumnKey[];
  labels: Required<ModelListLabels>;
  active: boolean;
  disabled: boolean;
  onRowClick?: (model: ModelRecord) => void;
  renderModelBadges?: (model: ModelRecord) => ReactNode;
  renderBestFor?: (model: ModelRecord) => ReactNode;
  getBestForBadges?: (model: ModelRecord) => ModelListBadge[];
  getTestStatus?: (model: ModelRecord) => string | undefined;
  onTestModel?: (model: ModelRecord, event: MouseEvent<HTMLButtonElement>) => void;
  testButtonTitle: string;
  rowClassName?: (model: ModelRecord) => string;
}

export function ModelListRow({
  model,
  columns,
  labels,
  active,
  disabled,
  onRowClick,
  renderModelBadges,
  renderBestFor,
  getBestForBadges,
  getTestStatus,
  onTestModel,
  testButtonTitle,
  rowClassName,
}: ModelListRowProps) {
  const testStatus = getTestStatus?.(model);
  const bestFor = renderBestFor
    ? renderBestFor(model)
    : <div className="chat-routing-badges">{renderBadgeList(
      getBestForBadges?.(model)
      ?? getModelUseCaseBadges(model).map(option => ({
        key: option.value,
        label: option.label,
        title: `Best for: ${option.label}`,
        className: 'chat-routing-badge--text',
      })),
    )}</div>;

  return (
    <tr
      data-testid="model-list-row"
      data-model-id={model.id}
      data-model-name={model.display_name}
      className={[
        'chat-online-row',
        active ? 'chat-online-row--active' : '',
        disabled ? 'chat-online-row--disabled' : '',
        rowClassName?.(model) ?? '',
      ].filter(Boolean).join(' ')}
      onClick={disabled ? undefined : () => onRowClick?.(model)}
    >
      {columns.includes('model') && (
        <td className="chat-online-td">
          <div className="model-list-name-row">
            <span className="chat-online-model-name">{model.display_name}</span>
            {renderModelBadges?.(model)}
          </div>
          <span className="chat-online-model-id">{model.model_name}</span>
        </td>
      )}
      {columns.includes('route') && (
        <td className="chat-online-td chat-online-td--c">
          <ModelRouteBadge model={model} />
        </td>
      )}
      {columns.includes('context') && (
        <td className="chat-online-td chat-online-td--r">
          {formatContextTokens(model.max_context_tokens)}
        </td>
      )}
      {columns.includes('cost') && (
        <td className="chat-online-td chat-online-td--c">
          <span className={`chat-online-badge ${modelCostClass(model)}`} title={costTitle(model)}>
            {costLabel(model)}
          </span>
        </td>
      )}
      {columns.includes('latency') && (
        <td className="chat-online-td chat-online-td--r">{latencyLabel(model)}</td>
      )}
      {columns.includes('bestFor') && (
        <td className="chat-online-td chat-online-td--c">{bestFor}</td>
      )}
      {columns.includes('test') && (
        <td className="chat-online-td chat-online-td--c">
          <button
            className={`chat-test-key-btn${testStatus === 'ok' ? ' chat-test-key-btn--ok' : testStatus === 'fail' ? ' chat-test-key-btn--fail' : ''}`}
            onClick={(event) => {
              event.stopPropagation();
              onTestModel?.(model, event);
            }}
            disabled={disabled || testStatus === 'testing'}
            title={testButtonTitle}
          >
            {testStatus === 'testing'
              ? labels.testRunning
              : testStatus === 'ok'
                ? labels.testOk
                : testStatus === 'fail'
                  ? labels.testFail
                  : labels.test}
          </button>
        </td>
      )}
      {columns.includes('active') && (
        <td className="chat-online-td chat-online-td--c">
          <span className={`chat-online-toggle${active ? ' chat-online-toggle--on' : ''}`}>
            {active ? labels.activeOn : labels.activeOff}
          </span>
        </td>
      )}
    </tr>
  );
}

export default function ModelListTable({
  models,
  columns = DEFAULT_COLUMNS,
  columnWidths,
  labels,
  activeIds,
  isActive,
  isDisabled,
  onRowClick,
  renderModelBadges,
  renderBestFor,
  getBestForBadges,
  getTestStatus,
  onTestModel,
  testButtonTitle = 'Test API key for this model',
  sortColumn,
  sortDirection = 'asc',
  sortableColumns,
  onSort,
  className = '',
  tableClassName = '',
  rowClassName,
  displayMode = 'full',
}: ModelListTableProps) {
  const mergedLabels = { ...DEFAULT_LABELS, ...labels };
  const sortable = new Set(sortableColumns ?? columns);

  return (
    <div className={`chat-online-table-wrap model-list-table-wrap model-list-table-wrap--${displayMode}${className ? ` ${className}` : ''}`}>
      <table className={`chat-online-table model-list-table${tableClassName ? ` ${tableClassName}` : ''}`}>
        <colgroup>
          {columns.map((column, index) => (
            <col key={column} style={{ width: columnWidths?.[index] ?? DEFAULT_WIDTHS[column] }} />
          ))}
        </colgroup>
        <thead>
          <tr>
            {columns.map((column) => {
              const isSortable = Boolean(onSort) && sortable.has(column);
              return (
                <th
                  key={column}
                  className={`chat-online-th ${ALIGN_CLASS[column] ?? ''}${isSortable ? ' chat-online-th--sortable' : ''}`}
                  onClick={isSortable ? () => onSort?.(column) : undefined}
                >
                  {mergedLabels[column]}
                  {isSortable ? sortIndicator(column, sortColumn, sortDirection) : null}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {models.map((model) => {
            const active = isActive ? isActive(model) : Boolean(activeIds?.has(model.id));
            const disabled = Boolean(isDisabled?.(model));

            return (
              <ModelListRow
                key={model.id}
                model={model}
                columns={columns}
                labels={mergedLabels}
                active={active}
                disabled={disabled}
                onRowClick={onRowClick}
                renderModelBadges={renderModelBadges}
                renderBestFor={renderBestFor}
                getBestForBadges={getBestForBadges}
                getTestStatus={getTestStatus}
                onTestModel={onTestModel}
                testButtonTitle={testButtonTitle}
                rowClassName={rowClassName}
              />
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
