import type { Metadata } from "next";
import { Abril_Fatface, Courier_Prime, Libre_Franklin } from "next/font/google";
import "./globals.css";

// Eski mezat afişi (kalın Didone), daktilo lot etiketi, okunaklı gövde
const display = Abril_Fatface({ variable: "--font-display-face", subsets: ["latin", "latin-ext"], weight: "400" });
const body = Libre_Franklin({ variable: "--font-body", subsets: ["latin", "latin-ext"] });
const ticket = Courier_Prime({ variable: "--font-ticket", subsets: ["latin", "latin-ext"], weight: ["400", "700"] });

export const metadata: Metadata = {
  title: "Dropt: Tükenmiş parçaların kapalı zarf müzayedesi",
  description: "Üretimi bitmiş kulaklıklar, saatler, kameralar ve koleksiyon parçaları. Teklifler mühürlü, kurucu bile göremez. Monad Testnet.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="tr" className={`${display.variable} ${body.variable} ${ticket.variable} h-full antialiased`}>
      <body className="min-h-full">{children}</body>
    </html>
  );
}
