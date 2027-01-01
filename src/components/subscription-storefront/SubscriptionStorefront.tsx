import type { ReactNode } from 'react';
import { useId, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';

import backIconUrl from './assets/icons/back.svg';
import moreIconUrl from './assets/icons/more.svg';
import { SubscriptionOfferSection } from './SubscriptionOfferSection.js';
import type {
  SubscriptionPlanSelection,
  SubscriptionStorefrontTheme,
  SubscriptionStorefrontView,
} from './model.js';
import './subscriptions.css';
import './sub-hab.css';
import './storefront-auth.css';
import './storefront-auth-overlay.css';

type StorefrontCssProperties = CSSProperties & {
  '--subscription-accent'?: string;
  '--subscription-accent-strong'?: string;
  '--subscription-page-background'?: string;
  '--subscription-surface'?: string;
  '--subscription-text'?: string;
};

function themeStyle(theme: SubscriptionStorefrontTheme | undefined): StorefrontCssProperties {
  return {
    ...(theme?.accent ? { '--subscription-accent': theme.accent } : {}),
    ...(theme?.accentStrong ? { '--subscription-accent-strong': theme.accentStrong } : {}),
    ...(theme?.pageBackground ? { '--subscription-page-background': theme.pageBackground } : {}),
    ...(theme?.surface ? { '--subscription-surface': theme.surface } : {}),
    ...(theme?.text ? { '--subscription-text': theme.text } : {}),
  };
}

function initialBillingOptions(view: SubscriptionStorefrontView): Record<string, string> {
  return Object.fromEntries(
    view.sections.flatMap((section) =>
      section.plans.flatMap((plan) => {
        const optionId = plan.initialBillingOptionId ?? plan.billingOptions[0]?.id;
        return optionId ? [[plan.id, optionId]] : [];
      }),
    ),
  );
}

const scopes = ['Вся сеть', 'Предложения отдельных станций'] as const;

function SubscriptionScopes({ children, stationOffer }: { children: ReactNode; stationOffer?: ReactNode }) {
  const id = useId();
  const [selected, setSelected] = useState(0);
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  if (!stationOffer) return children;

  return <>
    <div className="subscription-scope-tabs" role="tablist" aria-label="Где действует подписка">
      {scopes.map((label, index) => (
        <button key={label} type="button" role="tab" id={`${id}-tab-${index}`}
          ref={button => { tabs.current[index] = button; }}
          aria-controls={`${id}-panel-${index}`} aria-selected={selected === index}
          tabIndex={selected === index ? 0 : -1}
          onClick={() => setSelected(index)}
          onKeyDown={event => {
            const next = event.key === 'Home' ? 0 : event.key === 'End' ? scopes.length - 1
              : event.key === 'ArrowRight' ? (index + 1) % scopes.length
              : event.key === 'ArrowLeft' ? (index + scopes.length - 1) % scopes.length : null;
            if (next === null) return;
            event.preventDefault();
            setSelected(next);
            tabs.current[next]?.focus();
          }}>
          {label}
        </button>
      ))}
    </div>
    {/* Keep the network rail mounted to preserve its scroll position and billing selections. */}
    {[children, stationOffer].map((content, index) => (
      <div key={scopes[index]} className="subscription-scope-panel" role="tabpanel"
        id={`${id}-panel-${index}`} aria-labelledby={`${id}-tab-${index}`}
        hidden={selected !== index} tabIndex={0}>
        {content}
      </div>
    ))}
  </>;
}

export function SubscriptionStorefront(props: {
  readonly view: SubscriptionStorefrontView;
  readonly stationOffer?: ReactNode;
  readonly onBack?: () => void;
  readonly onMore?: () => void;
  readonly onChoose: (selection: SubscriptionPlanSelection, gesture?: Event) => void;
  readonly renderCheckoutAddon?: (selection: SubscriptionPlanSelection, disabled: boolean) => ReactNode;
}): React.JSX.Element {
  const defaults = useMemo(() => initialBillingOptions(props.view), [props.view]);
  const [selectedBillingOptions, setSelectedBillingOptions] =
    useState<Readonly<Record<string, string>>>(defaults);

  function selectBillingOption(planId: string, optionId: string): void {
    setSelectedBillingOptions((current) => ({ ...current, [planId]: optionId }));
  }

  return (
    <main
      className="subscription-storefront"
      style={themeStyle(props.view.theme)}
      data-storefront-id={props.view.id}
      data-layout={props.view.layout}
    >
      <div className="subscription-storefront__canvas">
        <nav className="subscription-storefront__navigation" aria-label="Навигация по витрине">
          {props.onBack ? (
            <button
              type="button"
              className="subscription-storefront__nav-button"
              aria-label="Назад"
              onClick={props.onBack}
            >
              <img
                className="subscription-storefront__nav-icon"
                src={backIconUrl}
                alt=""
                aria-hidden
              />
            </button>
          ) : (
            <a
              className="subscription-storefront__nav-button"
              href="/"
              aria-label="Вернуться на главную"
            >
              <img
                className="subscription-storefront__nav-icon"
                src={backIconUrl}
                alt=""
                aria-hidden
              />
            </a>
          )}
          {props.onMore ? <button
            type="button"
            className="subscription-storefront__nav-button"
            aria-label="Другие действия"
            onClick={props.onMore}
          >
            <img
              className="subscription-storefront__nav-icon"
              src={moreIconUrl}
              alt=""
              aria-hidden
            />
          </button> : null}
        </nav>

        <div className="subscription-storefront__content">
          <header className="subscription-storefront__hero">
            {props.view.markUrl ? (
              <img
                className="subscription-storefront__mark"
                src={props.view.markUrl}
                alt={props.view.markAlt ?? ''}
              />
            ) : null}
            <h1>{props.view.title}</h1>
            <p>{props.view.description}</p>
          </header>

          <SubscriptionScopes stationOffer={props.stationOffer}>
            <div className="subscription-storefront__sections">
              {props.view.sections.map((section) => (
                <SubscriptionOfferSection
                  key={section.id}
                  section={section}
                  selectedBillingOptions={selectedBillingOptions}
                  onBillingOptionChange={selectBillingOption}
                  onChoose={props.onChoose}
                  renderCheckoutAddon={props.renderCheckoutAddon}
                />
              ))}
            </div>
          </SubscriptionScopes>
        </div>
      </div>
    </main>
  );
}
