import { discoveryIsDegraded, type CaptureHealthMap } from "@/lib/capture/health";
import { AUTO_PLATFORMS, platformLabel } from "@/lib/platforms";
import { useLocale, type MessageKey } from "@/lib/i18n";

export interface DiscoveryHealthProps {
  health: CaptureHealthMap | null;
}

/**
 * Read-only view of the discovery diagnostic each platform's last self-test
 * persisted. Sits inside Options' advanced panel; absent data is not an error.
 */
export function DiscoveryHealth({ health }: DiscoveryHealthProps) {
  const { t } = useLocale();
  const rows = AUTO_PLATFORMS.flatMap((platform) => {
    const diagnostic = health?.[platform]?.lastDiscovery;
    return diagnostic ? [{ platform, diagnostic }] : [];
  });

  return (
    <div className="opt-discovery" data-testid="options-discovery">
      <div className="opt-field-head">
        <span className="opt-field-label">{t("options.discoveryTitle")}</span>
      </div>
      <p className="opt-field-hint">{t("options.discoveryHint")}</p>
      {rows.length === 0 ? (
        <p className="opt-field-hint opt-discovery-empty">{t("options.discoveryEmpty")}</p>
      ) : (
        <ul className="opt-discovery-list">
          {rows.map(({ platform, diagnostic }) => {
            const degraded = discoveryIsDegraded(diagnostic);
            const coverage = diagnostic.coverage;
            return (
              <li
                key={platform}
                className={`opt-discovery-row${degraded ? " is-degraded" : ""}`}
                data-degraded={degraded ? "true" : "false"}
              >
                <div className="opt-discovery-head">
                  <span className="opt-discovery-platform">{platformLabel(platform)}</span>
                  <span className="opt-discovery-status">
                    {t(degraded ? "options.discoveryDegraded" : "options.discoveryHealthy")}
                  </span>
                  <span className="opt-discovery-strategy">
                    {t(`capture.discovery.strategy.${diagnostic.strategy}` as MessageKey)}
                  </span>
                </div>
                {diagnostic.reasons.length > 0 ? (
                  <ul className="opt-discovery-reasons">
                    {diagnostic.reasons.map((reason) => {
                      const key = `capture.discovery.reason.${reason}` as MessageKey;
                      const label = t(key);
                      // Unknown future reason codes still show verbatim; the
                      // dictionary only translates the codes we know today.
                      return <li key={reason}>{label === key ? reason : label}</li>;
                    })}
                  </ul>
                ) : null}
                <div className="opt-discovery-coverage">
                  {coverage
                    ? t("options.discoveryCoverage", {
                        structured: coverage.structured,
                        fallback: coverage.fallback,
                        uncovered: coverage.uncovered,
                      })
                    : t("options.discoveryNoCoverage")}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
