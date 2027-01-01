import { Link } from "react-router-dom";

export default function ToolCard({
  title,
  description,
  path,
  status = "Live",
}) {
  const badgeClass =
    status === "Live"
      ? "bg-green-500/20 text-green-400"
      : status === "AWS AI"
        ? "bg-purple-500/20 text-purple-300"
        : status === "Partial"
          ? "bg-yellow-500/20 text-yellow-400"
          : "bg-red-500/20 text-red-400";

  return (
    <Link to={path}>
      <div className="h-full bg-white/5 border border-white/10 rounded-3xl p-6 hover:-translate-y-2 hover:border-purple-500/50 transition-all duration-300">
        <div className="flex justify-between items-center gap-3 mb-4">
          <h3 className="text-xl font-bold">{title}</h3>
          <span className={`text-xs px-3 py-1 rounded-full shrink-0 ${badgeClass}`}>
            {status}
          </span>
        </div>

        <p className="text-gray-400">{description}</p>
      </div>
    </Link>
  );
}
