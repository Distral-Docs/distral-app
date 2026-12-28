import { useId } from 'react';
import { AlertTriangle, Check, CircleDashed, Info, Plus, Trash2, Waypoints } from 'lucide-react';
import type { Ontology, OntologyIssue, PropertyValue } from '../api';
import {
  formatPropertyValue,
  humanizeName,
  issuesByField,
  parsePropertyInput,
  propertyFieldsFor,
  quickCheckProperty,
  relationIssues,
  relationsFrom,
  relationsOverMax,
  requiredSectionStatus,
  targetAllowed,
  undeclaredProperties,
  type PropertyField,
  type TypedRelationDraft,
} from '../ui/ontology-logic';
import { useDeveloperMode } from './DeveloperMode';
import { PagePicker, type PickablePage } from './PagePicker';

function FieldMessage({ id, messages, tone = 'red' }: { id: string; messages: string[]; tone?: 'red' | 'muted' }) {
  if (messages.length === 0) return null;
  return (
    <p
      id={id}
      className={`mt-1 text-2xs ${tone === 'red' ? 'text-[var(--status-red)]' : 'text-[var(--ink-muted)]'}`}
    >
      {messages.join(' ')}
    </p>
  );
}

function PropertyInput({
  field,
  value,
  onChange,
  pages,
  invalid,
  describedBy,
  inputId,
}: {
  field: PropertyField;
  value: PropertyValue | undefined;
  onChange: (next: PropertyValue | undefined) => void;
  pages: PickablePage[];
  invalid: boolean;
  describedBy?: string;
  inputId: string;
}) {
  const base =
    'w-full rounded-sm border bg-[var(--bg-card)] px-2 py-1 text-sm text-[var(--ink-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-soft)]';
  const border = invalid ? 'border-[var(--status-red-border)]' : 'border-[var(--border-subtle)] focus:border-[var(--accent)]';
  const common = {
    id: inputId,
    'aria-invalid': invalid || undefined,
    'aria-describedby': describedBy,
    'aria-required': field.required || undefined,
  };
  const { def } = field;

  if (def.type === 'boolean') {
    return (
      <label className="inline-flex items-center gap-2 text-sm text-[var(--ink-secondary)] cursor-pointer">
        <input
          {...common}
          type="checkbox"
          checked={value === true}
          onChange={(e) => onChange(e.target.checked)}
          className="w-4 h-4 accent-[var(--accent)]"
        />
        {value === true ? 'Yes' : 'No'}
      </label>
    );
  }
  if (def.type === 'enum') {
    const current = typeof value === 'string' ? value : '';
    const values = def.values ?? [];
    return (
      <select
        {...common}
        value={current}
        onChange={(e) => onChange(e.target.value || undefined)}
        className={`${base} ${border} cursor-pointer`}
      >
        <option value="">{field.required ? 'Choose…' : 'Not set'}</option>
        {current && !values.includes(current) && <option value={current}>{current} (not allowed)</option>}
        {values.map((v) => (
          <option key={v} value={v}>
            {v}
          </option>
        ))}
      </select>
    );
  }
  if (def.type === 'page_ref') {
    return (
      <PagePicker
        label={humanizeName(field.name)}
        value={typeof value === 'string' ? value : ''}
        onChange={(path) => onChange(path || undefined)}
        pages={pages}
        invalid={invalid}
        describedBy={describedBy}
      />
    );
  }
  const inputType = def.type === 'number' ? 'number' : def.type === 'date' ? 'date' : 'text';
  const shown =
    def.type === 'date' && typeof value === 'string' ? value.slice(0, 10) : formatPropertyValue(value);
  return (
    <input
      {...common}
      type={inputType}
      value={shown}
      step={def.type === 'number' ? 'any' : undefined}
      placeholder={def.type === 'string_list' ? 'Separate values with commas' : undefined}
      onChange={(e) => onChange(parsePropertyInput(def, e.target.value))}
      className={`${base} ${border}`}
    />
  );
}

/**
 * The structured part of a page: typed properties and typed relations from
 * _schema/ontology.yaml, plus the headings the page type needs. Problems show
 * next to the field they belong to, as you type.
 */
export function TypedFields({
  ontology,
  pageType,
  pagePath,
  properties,
  onPropertiesChange,
  relations,
  onRelationsChange,
  pages,
  issues,
  checking,
  content,
  onAddSections,
  compact = false,
}: {
  ontology: Ontology | null;
  pageType: string;
  pagePath: string;
  properties: Record<string, PropertyValue>;
  onPropertiesChange: (next: Record<string, PropertyValue>) => void;
  relations: TypedRelationDraft[];
  onRelationsChange: (next: TypedRelationDraft[]) => void;
  pages: PickablePage[];
  issues: OntologyIssue[];
  checking: boolean;
  content: string;
  onAddSections: (missing: string[]) => void;
  compact?: boolean;
}) {
  const developerMode = useDeveloperMode();
  const uid = useId();
  if (!ontology) {
    return (
      <p className="flex items-center gap-2 text-xs text-[var(--ink-muted)]">
        <Info className="w-3.5 h-3.5" aria-hidden="true" />
        This wiki has no ontology file, so pages have no typed properties or relations.
      </p>
    );
  }

  const fields = propertyFieldsFor(ontology, pageType);
  // Simple mode shows what there is to fill in, without the words for how it is checked.
  const showRelations = developerMode || relations.length > 0;
  const extra = undeclaredProperties(ontology, pageType, properties);
  const closed = ontology.types[pageType]?.additional_properties === false;
  const relOptions = relationsFrom(ontology, pageType);
  const byField = issuesByField(issues);
  const sections = requiredSectionStatus(ontology, pageType, content);
  const missingSections = sections.filter((s) => !s.present).map((s) => s.heading);
  const overMax = relationsOverMax(ontology, relations);
  const pageTypeOf = new Map(pages.map((p) => [p.path, p.page_type]));
  const exists = (ref: string) => pageTypeOf.has(ref) || ref.startsWith('dst_');
  const otherPages = pages.filter((p) => p.path !== pagePath);
  const typeDescription = ontology.types[pageType]?.description;

  function setProp(name: string, value: PropertyValue | undefined) {
    const next = { ...properties };
    if (value === undefined) delete next[name];
    else next[name] = value;
    onPropertiesChange(next);
  }

  function setRow(i: number, patch: Partial<TypedRelationDraft>) {
    onRelationsChange(relations.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));
  }

  const otherIssues = issues.filter(
    (i) =>
      !i.field.startsWith('properties.') &&
      !i.field.startsWith('relations[') &&
      i.field !== 'content_markdown',
  );
  const totalProblems = issues.length;

  return (
    <section
      aria-labelledby={`${uid}-heading`}
      className={
        compact
          ? 'space-y-4'
          : 'rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 sm:p-5 space-y-4'
      }
    >
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-[var(--border-subtle)]">
        <h2 id={`${uid}-heading`} className="text-xs font-medium text-[var(--ink-muted)]">
          {humanizeName(pageType)} {developerMode ? 'ontology' : 'details'}
        </h2>
        <span aria-live="polite" className="text-2xs text-[var(--ink-muted)]">
          {checking ? (
            'Checking…'
          ) : totalProblems > 0 ? (
            <span className="inline-flex items-center gap-1 text-[var(--status-red)]">
              <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />
              {totalProblems} {totalProblems === 1 ? 'problem' : 'problems'}
              {ontology.enforcement === 'warn' ? ' (will save with warnings)' : ' to fix before saving'}
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 text-[var(--status-green)]">
              <Check className="w-3.5 h-3.5" aria-hidden="true" />
              {developerMode ? 'Fits the ontology' : 'Complete'}
            </span>
          )}
        </span>
      </div>
      {typeDescription && <p className="-mt-2 text-xs text-[var(--ink-muted)]">{typeDescription}</p>}

      {/* Properties */}
      {fields.length === 0 && extra.length === 0 ? (
        developerMode && (
          <p className="text-xs text-[var(--ink-muted)]">
            {humanizeName(pageType)} pages have no typed properties.
          </p>
        )
      ) : (
        <dl
          className={
            compact
              ? 'space-y-2.5'
              : 'grid grid-cols-1 sm:grid-cols-[minmax(120px,170px)_1fr] gap-x-4 gap-y-2.5 items-start'
          }
        >
          {fields.map((field) => {
            const inputId = `${uid}-p-${field.name}`;
            const msgId = `${inputId}-msg`;
            const value = properties[field.name];
            const server = (byField.get(`properties.${field.name}`) ?? []).map((i) => i.message);
            const quick = quickCheckProperty(field, value, exists);
            const messages = server.length ? server : quick && value !== undefined ? [quick] : [];
            const hint = field.def.description ? [field.def.description] : [];
            return (
              <div key={field.name} className="contents">
                <dt className="pt-1.5">
                  <label htmlFor={inputId} className="text-xs font-medium text-[var(--ink-secondary)]">
                    {humanizeName(field.name)}
                    {field.required && (
                      <span className="text-[var(--status-red)]" aria-hidden="true">
                        {' '}
                        *
                      </span>
                    )}
                    {field.required && <span className="sr-only"> (required)</span>}
                  </label>
                </dt>
                <dd className="min-w-0">
                  <PropertyInput
                    field={field}
                    value={value}
                    onChange={(v) => setProp(field.name, v)}
                    pages={otherPages}
                    invalid={messages.length > 0}
                    describedBy={messages.length || hint.length ? msgId : undefined}
                    inputId={inputId}
                  />
                  {messages.length > 0 ? (
                    <FieldMessage id={msgId} messages={messages} />
                  ) : (
                    <FieldMessage id={msgId} messages={hint} tone="muted" />
                  )}
                </dd>
              </div>
            );
          })}
          {extra.map((name) => {
            const inputId = `${uid}-x-${name}`;
            const msgs = (byField.get(`properties.${name}`) ?? []).map((i) => i.message);
            return (
              <div key={name} className="contents">
                <dt className="pt-1.5">
                  <label htmlFor={inputId} className="text-xs font-medium text-[var(--ink-muted)]">
                    {humanizeName(name)}
                  </label>
                </dt>
                <dd className="min-w-0 flex items-start gap-2">
                  <div className="flex-1 min-w-0">
                    <input
                      id={inputId}
                      type="text"
                      value={formatPropertyValue(properties[name])}
                      onChange={(e) => setProp(name, e.target.value)}
                      aria-invalid={msgs.length > 0 || undefined}
                      aria-describedby={`${inputId}-msg`}
                      className="w-full rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-card)] px-2 py-1 text-sm text-[var(--ink-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-soft)]"
                    />
                    <FieldMessage
                      id={`${inputId}-msg`}
                      messages={
                        msgs.length
                          ? msgs
                          : [closed ? 'Not declared for this type.' : 'Not declared for this type; kept as written.']
                      }
                      tone={msgs.length || closed ? 'red' : 'muted'}
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => setProp(name, undefined)}
                    aria-label={`Remove property ${humanizeName(name)}`}
                    className="mt-1 p-1 rounded-sm text-[var(--ink-muted)] hover:text-[var(--status-red)] hover:bg-[var(--bg-hover)] cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </dd>
              </div>
            );
          })}
        </dl>
      )}

      {/* Relations */}
      {showRelations && (
        <div className="space-y-2">
          <h3 className="flex items-center gap-1.5 text-xs font-semibold text-[var(--ink-secondary)]">
            <Waypoints className="w-3.5 h-3.5" aria-hidden="true" />
            {developerMode ? 'Relations' : 'Links to other pages'}
          </h3>
          {relations.length === 0 && (
            <p className="text-xs text-[var(--ink-muted)]">
              {relOptions.length
                ? 'Connect this page to others with a named relation, like implements or depends on.'
                : `The ontology has no relations that start from ${humanizeName(pageType)} pages.`}
            </p>
          )}
          <ul className="space-y-2">
            {relations.map((row, i) => {
              const rowIssues = relationIssues(byField, i).map((x) => x.message);
              const msgId = `${uid}-r${i}-msg`;
              const def = ontology.relations[row.rel];
              const known = relOptions.some((o) => o.name === row.rel);
              const targetType = pageTypeOf.get(row.to);
              const quick: string[] = [];
              if (row.rel && row.to && targetType && !targetAllowed(ontology, row.rel, targetType)) {
                quick.push(`${humanizeName(row.rel)} can't point to a ${targetType} page.`);
              }
              if (row.to && row.to === pagePath) quick.push('A page can’t relate to itself.');
              if (overMax.includes(row.rel) && def?.max !== undefined) {
                quick.push(`At most ${def.max} ${humanizeName(row.rel)} per page.`);
              }
              const messages = rowIssues.length ? rowIssues : quick;
              return (
                <li key={i} className="flex flex-col gap-1.5">
                  <div className={compact ? 'flex flex-col gap-1.5' : 'flex flex-wrap sm:flex-nowrap items-center gap-2'}>
                    <div className={compact ? 'flex items-center gap-1.5' : 'contents'}>
                      <select
                        aria-label={`Relation ${i + 1} type`}
                        value={row.rel}
                        onChange={(e) => setRow(i, { rel: e.target.value })}
                        aria-invalid={messages.length > 0 || undefined}
                        aria-describedby={messages.length ? msgId : undefined}
                        className={`${compact ? 'flex-1 min-w-0' : ''} rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-card)] px-2 py-1 text-xs text-[var(--ink-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-soft)] cursor-pointer`}
                      >
                        <option value="">Choose relation…</option>
                        {!known && row.rel && <option value={row.rel}>{humanizeName(row.rel)} (not allowed)</option>}
                        {relOptions.map((o) => (
                          <option key={o.name} value={o.name} title={o.def.description}>
                            {humanizeName(o.name)}
                          </option>
                        ))}
                      </select>
                      {compact && (
                        <button
                          type="button"
                          onClick={() => onRelationsChange(relations.filter((_, idx) => idx !== i))}
                          aria-label={`Remove relation ${i + 1}`}
                          className="p-1 rounded-sm text-[var(--ink-muted)] hover:text-[var(--status-red)] hover:bg-[var(--bg-hover)] cursor-pointer shrink-0"
                        >
                          <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      )}
                    </div>
                    <PagePicker
                      label={`Relation ${i + 1} target page`}
                      value={row.to}
                      onChange={(path) => setRow(i, { to: path })}
                      pages={otherPages}
                      isAllowed={row.rel ? (p) => !p.page_type || targetAllowed(ontology, row.rel, p.page_type) : undefined}
                      disallowedNote={row.rel ? `not a ${humanizeName(row.rel)} target` : undefined}
                      invalid={messages.length > 0}
                      describedBy={messages.length ? msgId : undefined}
                    />
                    {!compact && (
                      <button
                        type="button"
                        onClick={() => onRelationsChange(relations.filter((_, idx) => idx !== i))}
                        aria-label={`Remove relation ${i + 1}`}
                        className="p-1.5 rounded-sm text-[var(--ink-muted)] hover:text-[var(--status-red)] hover:bg-[var(--bg-hover)] cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                  {messages.length > 0 ? (
                    <FieldMessage id={msgId} messages={messages} />
                  ) : def?.description ? (
                    <p className="text-2xs text-[var(--ink-muted)]">{def.description}</p>
                  ) : null}
                </li>
              );
            })}
          </ul>
          {relOptions.length > 0 && (
            <button
              type="button"
              onClick={() => onRelationsChange([...relations, { rel: relOptions.length === 1 ? relOptions[0]!.name : '', to: '' }])}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-sm text-xs font-medium text-[var(--accent)] hover:bg-[var(--accent-soft)] cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" aria-hidden="true" />
              Add relation
            </button>
          )}
        </div>
      )}

      {/* Required sections */}
      {sections.length > 0 && (
        <div className="space-y-1.5">
          <h3 className="text-xs font-semibold text-[var(--ink-secondary)]">Sections this page needs</h3>
          <ul className="flex flex-wrap gap-1.5">
            {sections.map((s) => (
              <li
                key={s.heading}
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-sm text-xs border ${
                  s.present
                    ? 'border-[var(--status-green-border)] text-[var(--status-green)] bg-[var(--status-green-bg)]'
                    : 'border-[var(--border-default)] text-[var(--ink-secondary)] bg-[var(--bg-card)]'
                }`}
              >
                {s.present ? (
                  <Check className="w-3 h-3" aria-hidden="true" />
                ) : (
                  <CircleDashed className="w-3 h-3" aria-hidden="true" />
                )}
                {s.heading}
                <span className="sr-only">{s.present ? ' (present)' : ' (missing)'}</span>
              </li>
            ))}
          </ul>
          {missingSections.length > 0 && (
            <button
              type="button"
              onClick={() => onAddSections(missingSections)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-sm text-xs font-medium text-[var(--accent)] hover:bg-[var(--accent-soft)] cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" aria-hidden="true" />
              Add missing {missingSections.length === 1 ? 'heading' : 'headings'}
            </button>
          )}
        </div>
      )}

      {otherIssues.length > 0 && (
        <ul className="text-2xs text-[var(--status-red)] list-disc pl-5">
          {otherIssues.map((i, idx) => (
            <li key={idx}>{i.message}</li>
          ))}
        </ul>
      )}
    </section>
  );
}
