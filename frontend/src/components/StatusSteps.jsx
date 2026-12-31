import { FaCheckCircle, FaTimesCircle } from "react-icons/fa";
import { ClipLoader } from "react-spinners";

export default function StatusSteps({ status, message }) {
  if (!status || status === "idle") return null;

  const isError = status === "failed";
  const isDone = status === "completed";

  const colorClass = isError
    ? "bg-red-500/10 border-red-500/30 text-red-200"
    : isDone
      ? "bg-green-500/10 border-green-500/30 text-green-200"
      : "bg-purple-500/10 border-purple-500/30 text-purple-100";

  const label =
    status === "uploading"
      ? "Uploading..."
      : status === "processing"
        ? "Processing..."
        : status === "completed"
          ? "Completed"
          : "Failed";

  return (
    <div className={`mt-6 border rounded-2xl p-4 flex items-center gap-3 ${colorClass}`}>
      {isError ? (
        <FaTimesCircle className="text-red-400 text-xl shrink-0" />
      ) : isDone ? (
        <FaCheckCircle className="text-green-400 text-xl shrink-0" />
      ) : (
        <ClipLoader color="#c084fc" size={20} />
      )}
      <div className="text-sm">
        <p className="font-semibold">{label}</p>
        {message && <p className="opacity-85 mt-0.5">{message}</p>}
      </div>
    </div>
  );
}
