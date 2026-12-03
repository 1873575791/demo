import { useEffect, useRef, useState } from "react";
import { request } from "./api";

const protocols = {
  hysteria2: { name: "Hysteria 2", unit: "台客户端" },
  xray: { name: "Xray", unit: "个来源 IP" },
};
const units = ["B", "KiB", "MiB", "GiB", "TiB", "PiB", "EiB"];
const amount = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 });

function formatBytes(bytes) {
  let index = 0;
  while (bytes >= 1024 && index < units.length - 1) {
    bytes /= 1024;
    index += 1;
  }
  return `${amount.format(bytes)} ${units[index]}`;
}

function formatMetric(bytes) {
  return Number.isFinite(bytes) ? formatBytes(bytes) : "未知";
}

function speed(bytesPerSecond) {
  return Number.isFinite(bytesPerSecond)
    ? `${formatBytes(bytesPerSecond)}/s`
    : "测速中";
}

const chartPoints = 120;
const chartWidth = 640;
const chartHeight = 220;
const chartTicks = [1, 2 / 3, 1 / 3, 0];

function SpeedChart({ history }) {
  const [hover, setHover] = useState(null);
  const peak = history.reduce(
    (max, point) => Math.max(max, point.upload, point.download),
    1024,
  );
  const x = (index) =>
    history.length > 1 ? (index / (history.length - 1)) * chartWidth : 0;
  const y = (value) => chartHeight - (value / peak) * chartHeight;
  const line = (key) =>
    history
      .map(
        (point, index) =>
          `${index ? "L" : "M"}${x(index).toFixed(1)},${y(point[key]).toFixed(1)}`,
      )
      .join("");
  const area = (key) =>
    `${line(key)}L${chartWidth},${chartHeight}L0,${chartHeight}Z`;
  const stamps = [0, 1 / 3, 2 / 3, 1]
    .map((fraction) => history[Math.round(fraction * (history.length - 1))]?.at)
    .filter((at, index, all) => at != null && all.indexOf(at) === index);
  const point = hover == null ? null : (history[hover] ?? null);
  const cursorLeft = point ? (x(hover) / chartWidth) * 100 : 0;
  function track(event) {
    if (history.length < 2) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (!rect.width) return;
    const fraction = Math.min(
      1,
      Math.max(0, (event.clientX - rect.left) / rect.width),
    );
    setHover(Math.round(fraction * (history.length - 1)));
  }
  return (
    <div className="usage-chart">
      <div className="usage-chart-y" aria-hidden="true">
        {chartTicks.map((fraction) => (
          <span key={fraction}>{formatBytes(peak * fraction)}/s</span>
        ))}
      </div>
      <div className="usage-chart-plot">
        <div
          className="usage-chart-area"
          onMouseMove={track}
          onMouseLeave={() => setHover(null)}
        >
          <svg
            viewBox={`0 0 ${chartWidth} ${chartHeight}`}
            preserveAspectRatio="none"
            role="img"
            aria-label="节点上传下载速度曲线"
          >
            {chartTicks.map((fraction) => (
              <line
                key={fraction}
                className="usage-chart-grid"
                x1="0"
                x2={chartWidth}
                y1={chartHeight - fraction * chartHeight}
                y2={chartHeight - fraction * chartHeight}
              />
            ))}
            {history.length > 1 && (
              <>
                <path className="usage-area-down" d={area("download")} />
                <path className="usage-area-up" d={area("upload")} />
                <path className="usage-line-down" d={line("download")} />
                <path className="usage-line-up" d={line("upload")} />
              </>
            )}
          </svg>
          {point && (
            <>
              <span
                className="usage-chart-cursor"
                style={{ left: `${cursorLeft}%` }}
              />
              <span
                className="usage-chart-dot usage-chart-dot-up"
                style={{
                  left: `${cursorLeft}%`,
                  top: `${(y(point.upload) / chartHeight) * 100}%`,
                }}
              />
              <span
                className="usage-chart-dot usage-chart-dot-down"
                style={{
                  left: `${cursorLeft}%`,
                  top: `${(y(point.download) / chartHeight) * 100}%`,
                }}
              />
              <div
                className="usage-chart-tip"
                style={{ left: `${Math.min(88, Math.max(12, cursorLeft))}%` }}
              >
                <span>
                  {new Date(point.at * 1000).toTimeString().slice(0, 8)}
                </span>
                <span className="usage-rate-up">
                  ↑ {formatBytes(point.upload)}/s
                </span>
                <span className="usage-rate-down">
                  ↓ {formatBytes(point.download)}/s
                </span>
              </div>
            </>
          )}
        </div>
        <div className="usage-chart-x" aria-hidden="true">
          {stamps.map((at) => (
            <span key={at}>
              {new Date(at * 1000).toTimeString().slice(0, 8)}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

const cardIcons = {
  online: "M2 8h3l2-5 3 10 2-5h2",
  up: "M8 13V3m0 0L4 7m4-4 4 4",
  down: "M8 3v10m0 0 4-4m-4 4-4-4",
  speedUp: "M2 14h12M8 11V4m0 0L5 7m3-3 3 3",
  speedDown: "M2 14h12M8 4v7m0 0 3-3m-3 3-3-3",
  links: "M6 10l4-4M7 4l1-1a3 3 0 0 1 4 4l-1 1M9 12l-1 1a3 3 0 0 1-4-4l1-1",
  total: "M12 4H4l4 4-4 4h8",
};

function UsageCard({ icon, label, value, wide, children }) {
  return (
    <div className={`usage-card${wide ? " usage-card-wide" : ""}`}>
      <h3 className="usage-card-label">
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <path d={cardIcons[icon]} />
        </svg>
        {label}
      </h3>
      {value != null && <p className="usage-card-value">{value}</p>}
      {children}
    </div>
  );
}

function UsageDetails({ dialog, usage, connection }) {
  // The details table lists online devices only.
  const devices = (usage?.devices ?? []).filter(
    (device) => device.online === true,
  );
  const hasDevices = devices.length > 0;
  const reconnecting = connection === "reconnecting";
  const incomplete = usage?.detailsIncomplete;
  let emptyState = "offline";
  let emptyMessage = "当前没有在线设备。";
  if (usage === null) {
    emptyState = "loading";
    emptyMessage = "正在读取设备详情…";
  } else if (usage.unavailable || !usage.sources?.length || !usage.devices) {
    emptyState = "unavailable";
    emptyMessage = "设备详情未知。";
  }

  return (
    <dialog
      ref={dialog}
      className={`ui-panel usage-dialog${hasDevices ? "" : " usage-dialog-empty"}`}
      aria-labelledby="usage-details-title"
    >
      <header className="usage-dialog-header">
        <h3 id="usage-details-title">设备流量详情</h3>
        <form method="dialog">
          <button
            type="submit"
            className="ui-button usage-dialog-close"
            aria-label="关闭"
          />
        </form>
      </header>
      <div className="usage-dialog-body">
        {hasDevices ? (
          <>
            {reconnecting && (
              <p className="usage-reconnecting" role="status">
                实时连接已断开，正在重连。
              </p>
            )}
            <div
              className="usage-table-scroll"
              role="region"
              aria-label="设备流量表"
              tabIndex={0}
            >
              <table className="usage-table">
                <thead>
                  <tr>
                    <th scope="col">设备名</th>
                    <th scope="col">累计流量</th>
                    <th scope="col">来源 IP</th>
                    <th scope="col">节点</th>
                    <th scope="col">上传</th>
                    <th scope="col">下载</th>
                    <th scope="col">状态</th>
                  </tr>
                </thead>
                <tbody>
                  {devices.map(
                    (
                      {
                        deviceId,
                        protocol,
                        name,
                        ips,
                        uploadBytes,
                        downloadBytes,
                        online = true,
                      },
                      index,
                    ) => (
                      <tr key={deviceId ?? index}>
                        <th scope="row">{name ?? "未知设备"}</th>
                        <td>
                          {uploadBytes == null || downloadBytes == null
                            ? "未知"
                            : formatMetric(uploadBytes + downloadBytes)}
                        </td>
                        <td>
                          {ips?.length
                            ? ips.map((ip) => (
                                <span className="usage-ip" key={ip}>
                                  {ip}
                                </span>
                              ))
                            : "未知"}
                        </td>
                        <td>{protocols[protocol].name}</td>
                        <td>{formatMetric(uploadBytes)}</td>
                        <td>{formatMetric(downloadBytes)}</td>
                        <td>
                          {online === null ? "未知" : online ? "在线" : "离线"}
                        </td>
                      </tr>
                    ),
                  )}
                </tbody>
              </table>
            </div>
            <p className="usage-note usage-scroll-hint">左右滑动查看全部列</p>
          </>
        ) : (
          <div
            className={`usage-empty-state usage-empty-${emptyState}`}
            role="status"
          >
            <span className="usage-empty-icon" aria-hidden="true" />
            <p>{emptyMessage}</p>
            {reconnecting && (
              <p className="usage-note">实时连接已断开，正在重连。</p>
            )}
          </div>
        )}
        {incomplete && (
          <p className="usage-note usage-details-note">
            部分设备详情不可用。共享凭据的流量按身份汇总，Hysteria 2
            节点暂未提供来源 IP。
          </p>
        )}
      </div>
    </dialog>
  );
}

export default function SubscriptionUsage() {
  const [usage, setUsage] = useState(null);
  const [history, setHistory] = useState([]);
  const [connection, setConnection] = useState("connecting");
  const dialog = useRef(null);
  const previous = useRef(null);

  useEffect(() => {
    const controller = new AbortController();
    const url = new URL("/api/usage/ws", window.location.href);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    let socket;
    let timer;
    let delay = 1000;
    let receivedSnapshot = false;
    let fallback;

    // Node speed comes from the counter delta between consecutive snapshots.
    function applySnapshot(data) {
      const prev = previous.current;
      previous.current = data;
      const elapsed = prev?.observedAt ? data.observedAt - prev.observedAt : 0;
      let upload = 0;
      let download = 0;
      let known = false;
      if (elapsed > 0) {
        for (const source of data.sources ?? []) {
          const old = prev.sources?.find((s) => s.protocol === source.protocol);
          if (!old) continue;
          if (
            Number.isFinite(source.uploadBytes) &&
            Number.isFinite(old.uploadBytes)
          ) {
            upload += Math.max(0, source.uploadBytes - old.uploadBytes);
            known = true;
          }
          if (
            Number.isFinite(source.downloadBytes) &&
            Number.isFinite(old.downloadBytes)
          ) {
            download += Math.max(0, source.downloadBytes - old.downloadBytes);
            known = true;
          }
        }
      }
      const rate = known
        ? { upload: upload / elapsed, download: download / elapsed }
        : null;
      if (rate && Number.isFinite(data.observedAt)) {
        // Rolling window behind the speed curve.
        setHistory((points) => [
          ...points.slice(1 - chartPoints),
          { ...rate, at: data.observedAt },
        ]);
      }
      setUsage(data);
    }

    // Keep a single snapshot available while the WebSocket is being enabled or restored.
    async function loadSnapshot() {
      try {
        const snapshot = await request("/api/usage", {
          signal: controller.signal,
        });
        if (!controller.signal.aborted && !receivedSnapshot)
          applySnapshot(snapshot);
        return true;
      } catch (error) {
        if (!controller.signal.aborted && !receivedSnapshot) {
          setUsage(
            error.status === 404 ? { sources: [] } : { unavailable: true },
          );
          if (error.status === 401) setConnection("unavailable");
        }
        return error.status !== 401;
      }
    }

    async function reconnect(event) {
      if (controller.signal.aborted) return;
      if (event?.code === 1008) {
        setUsage({ unavailable: true });
        setConnection("unavailable");
        return;
      }
      setConnection("reconnecting");
      if (!receivedSnapshot) {
        fallback ??= loadSnapshot();
        if (!(await fallback) || controller.signal.aborted) return;
      }
      timer = setTimeout(connect, delay);
      delay = Math.min(delay * 2, 30000);
    }

    function connect() {
      try {
        socket = new WebSocket(url);
      } catch {
        setConnection("unavailable");
        loadSnapshot();
        return;
      }
      socket.onclose = reconnect;
      socket.onmessage = (event) => {
        let data;
        try {
          data = JSON.parse(event.data);
        } catch {
          return;
        }
        if (controller.signal.aborted || !Array.isArray(data?.sources)) return;
        receivedSnapshot = true;
        delay = 1000;
        applySnapshot(data);
        setConnection("live");
      };
    }

    connect();
    return () => {
      controller.abort();
      clearTimeout(timer);
      if (socket) {
        socket.onclose = null;
        socket.onmessage = null;
        socket.close();
      }
    };
  }, []);

  const sources = usage?.sources ?? [];
  const traffic = sources.filter(
    (source) =>
      Number.isFinite(source.uploadBytes) &&
      Number.isFinite(source.downloadBytes),
  );
  const upload = traffic.reduce((sum, source) => sum + source.uploadBytes, 0);
  const download = traffic.reduce(
    (sum, source) => sum + source.downloadBytes,
    0,
  );
  const counted = sources.filter((source) =>
    Number.isFinite(source.onlineCount),
  );
  const connections = counted.length
    ? counted.reduce((sum, source) => sum + source.onlineCount, 0)
    : null;
  // Displayed speed is a 5s moving average so short bursts stay readable.
  const recent = history.slice(-5);
  const rates = recent.length
    ? {
        upload:
          recent.reduce((sum, point) => sum + point.upload, 0) / recent.length,
        download:
          recent.reduce((sum, point) => sum + point.download, 0) /
          recent.length,
      }
    : null;

  return (
    <section
      className="ui-panel subscription-usage"
      aria-labelledby="usage-title"
    >
      <div className="usage-heading">
        <div className="usage-heading-actions">
          <h2 id="usage-title" className="ui-section-title">
            连接与流量
          </h2>
          <button
            type="button"
            className="ui-button usage-details-trigger"
            aria-haspopup="dialog"
            onClick={() => dialog.current.showModal()}
          >
            查看详情
          </button>
        </div>
        <span className="usage-note">
          {
            {
              connecting: "正在连接",
              live: "实时更新",
              reconnecting: "正在重连",
              unavailable: "实时更新不可用",
            }[connection]
          }
        </span>
      </div>
      {sources.length ? (
        <>
          <div className="usage-board">
            <div className="usage-chart-card">
              <header className="usage-chart-head">
                <p className="usage-chart-rates">
                  <span className="usage-rate-up">
                    ↑ {speed(rates?.upload)}
                  </span>
                  <span className="usage-rate-down">
                    ↓ {speed(rates?.download)}
                  </span>
                </p>
                <p className="usage-chart-legend">
                  <span className="usage-legend-up">上传</span>
                  <span className="usage-legend-down">下载</span>
                </p>
              </header>
              <SpeedChart history={history} />
            </div>
            <div className="usage-cards">
              <UsageCard icon="online" label="在线接入" wide>
                <dl className="usage-readings">
                  {sources.map(({ protocol, onlineCount }) => (
                    <div key={protocol}>
                      <dt>{protocols[protocol].name}</dt>
                      <dd>
                        {onlineCount == null
                          ? "暂不可用"
                          : `${amount.format(onlineCount)} ${protocols[protocol].unit}`}
                      </dd>
                    </div>
                  ))}
                </dl>
                <p className="usage-note">
                  客户端和来源 IP 分开统计，共用订阅时无法区分实际人数。
                </p>
              </UsageCard>
              <UsageCard
                icon="up"
                label="上传"
                wide
                value={traffic.length ? formatBytes(upload) : "未知"}
              />
              <UsageCard
                icon="down"
                label="下载"
                wide
                value={traffic.length ? formatBytes(download) : "未知"}
              />
              <UsageCard
                icon="speedUp"
                label="上传速度"
                value={speed(rates?.upload)}
              />
              <UsageCard
                icon="speedDown"
                label="下载速度"
                value={speed(rates?.download)}
              />
              <UsageCard
                icon="links"
                label="连接数"
                value={
                  connections == null ? "暂不可用" : amount.format(connections)
                }
              />
              <UsageCard
                icon="total"
                label="累计流量"
                value={traffic.length ? formatBytes(upload + download) : "未知"}
              />
            </div>
          </div>
          <p className="usage-note usage-board-note">
            {traffic.length < sources.length ? "部分节点暂无数据。" : ""}
            节点计数器清零后重新累计。速度为近 5 秒平均。
          </p>
        </>
      ) : (
        <p role="status" className="usage-note">
          {usage === null
            ? "正在读取节点统计…"
            : usage.unavailable
              ? "暂时无法读取节点统计。"
              : "服务端尚未接入节点统计。"}
        </p>
      )}
      <UsageDetails dialog={dialog} usage={usage} connection={connection} />
    </section>
  );
}
