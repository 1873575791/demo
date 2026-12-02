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

function UsageDetails({ dialog, usage, connection }) {
  const devices = usage?.devices ?? [];
  const hasDevices = devices.length > 0;
  const reconnecting = connection === "reconnecting";
  const incomplete = usage?.detailsIncomplete;
  let emptyState = "offline";
  let emptyMessage = "当前没有在线设备。";
  if (usage === null) {
    emptyState = "loading";
    emptyMessage = "正在读取设备详情…";
  } else if (
    usage.unavailable ||
    incomplete ||
    !usage.sources?.length ||
    !usage.devices
  ) {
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
  const [connection, setConnection] = useState("connecting");
  const dialog = useRef(null);

  useEffect(() => {
    const controller = new AbortController();
    const url = new URL("/api/usage/ws", window.location.href);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    let socket;
    let timer;
    let delay = 1000;
    let receivedSnapshot = false;
    let fallback;

    // Keep a single snapshot available while the WebSocket is being enabled or restored.
    async function loadSnapshot() {
      try {
        const snapshot = await request("/api/usage", {
          signal: controller.signal,
        });
        if (!controller.signal.aborted && !receivedSnapshot) setUsage(snapshot);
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
        setUsage(data);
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
        <div className="usage-grid">
          <div className="usage-metric">
            <h3>当前在线接入</h3>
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
          </div>
          <div className="usage-metric">
            <h3>节点累计流量</h3>
            {traffic.length ? (
              <>
                <p className="usage-total">{formatBytes(upload + download)}</p>
                <p className="usage-directions">
                  上传 {formatBytes(upload)}
                  <span>下载 {formatBytes(download)}</span>
                </p>
                <p className="usage-note">
                  {traffic.length < sources.length ? "部分节点暂无数据。" : ""}
                  节点计数器清零后重新累计。
                </p>
              </>
            ) : (
              <p className="usage-note">暂时无法读取流量统计。</p>
            )}
          </div>
        </div>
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
