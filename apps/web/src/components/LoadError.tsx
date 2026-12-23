import { motion } from 'motion/react'
import { RefreshCw, WifiOff } from 'lucide-react'

/** The error state of a screen that could not load: the reason, and a way to try again. */
export function LoadError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} role="alert" className="flex flex-col items-center gap-3 rounded-3xl border border-coral/30 bg-coral/5 p-10 text-center">
      <motion.span animate={{ rotate: [0, -8, 8, 0] }} transition={{ duration: 0.6, delay: 0.2 }} className="text-coral">
        <WifiOff size={28} />
      </motion.span>
      <p className="max-w-md text-sm text-paper/80">{message || 'This could not be loaded.'}</p>
      <button onClick={onRetry} className="flex items-center gap-1.5 rounded-full border border-paper/20 px-4 py-1.5 text-sm hover:border-paper/50">
        <RefreshCw size={13} /> Try again
      </button>
    </motion.div>
  )
}
