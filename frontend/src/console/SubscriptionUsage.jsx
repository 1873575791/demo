import { useEffect, useState } from "react";
import { request } from "./api";

const protocols = {
  hysteria2: { name: "Hysteria 2", unit: "台客户端" },
  xray: { name: "Xray", unit: "个来源 IP" },
};
const units = ["B", "KiB", "MiB", "GiB", "TiB", "PiB", "EiB"];
const amount = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 });
const clock = new Intl.DateTimeFormat("zh-CN", { timeStyle: "medium", hour12: false });

function formatBytes(bytes) {
  let index = 0;
  while (bytes >= 1024 && index < units.length - 1) {
    bytes /= 1024;
    index += 1;
  }
  return `${amount.format(bytes)} ${units[index]}`;
}

export default function SubscriptionUsage() {
  const [usage, setUsage] = useState(null);

  useEffect(() => {
    const controller = new AbortController();
    let timer;
    async function refresh() {
      try {
        const snapshot = await request("/api/usage", { signal: controller.signal });
        if (controller.signal.aborted) return;
        setUsage(snapshot);
        if (!snapshot.sources?.length) return;
      } catch (error) {
        if (controller.signal.aborted) return;
        if (error.status === 404) {
          setUsage({ sources: [] });
          return;
        }
        setUsage({ unavailable: true });
      }
      timer = setTimeout(refresh, 15000);
    }
    refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, []);

  const sources = usage?.sources ?? [];
  const traffic = sources.filter(source =>
    Number.isFinite(source.uploadBytes) && Number.isFinite(source.downloadBytes),
  );
  const upload = traffic.reduce((sum, source) => sum + source.uploadBytes, 0);
  const download = traffic.reduce((sum, source) => sum + source.downloadBytes, 0);
  const hasData = traffic.length > 0 || sources.some(source => Number.isFinite(source.onlineCount));

  return (
    <section className="ui-panel subscription-usage" aria-labelledby="usage-title">
      <div className="usage-heading">
        <h2 id="usage-title" className="ui-section-title">连接与流量</h2>
        {hasData && usage.observedAt ? (
          <span className="usage-note">{clock.format(usage.observedAt * 1000)} 更新 · 每 15 秒刷新</span>
        ) : null}
      </div>
      {sources.length ? (
        <div className="usage-grid">
          <div className="usage-metric">
            <h3>当前在线接入</h3>
            <dl className="usage-readings">
              {sources.map(({ protocol, onlineCount }) => (
                <div key={protocol}>
                  <dt>{protocols[protocol].name}</dt>
                  <dd>{onlineCount == null ? "暂不可用" : `${amount.format(onlineCount)} ${protocols[protocol].unit}`}</dd>
                </div>
              ))}
            </dl>
            <p className="usage-note">客户端和来源 IP 分开统计，共用订阅时无法区分实际人数。</p>
          </div>
          <div className="usage-metric">
            <h3>节点累计流量</h3>
            {traffic.length ? (
              <>
                <p className="usage-total">{formatBytes(upload + download)}</p>
                <p className="usage-directions">上传 {formatBytes(upload)}<span>下载 {formatBytes(download)}</span></p>
                <p className="usage-note">
                  {traffic.length < sources.length ? "部分节点暂无数据。" : ""}节点计数器清零后重新累计。
                </p>
              </>
            ) : <p className="usage-note">暂时无法读取流量统计。</p>}
          </div>
        </div>
      ) : (
        <p role="status" className="usage-note">
          {usage === null ? "正在读取节点统计…" : usage.unavailable ? "暂时无法读取节点统计。" : "服务端尚未接入节点统计。"}
        </p>
      )}
    </section>
  );
}
