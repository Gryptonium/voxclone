import { HostedGate } from '@/components/hosted-gate';

export default function Layout({ children }: { children: React.ReactNode }) {
  return <HostedGate feature="The audio editor">{children}</HostedGate>;
}
