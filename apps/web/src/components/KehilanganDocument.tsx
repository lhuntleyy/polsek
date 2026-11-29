import type { Letterhead, MissingPersonData } from "../lib/lp";
import { formatBirthPlaceDate, formatSignDate, formatVisitTime } from "../lib/lp";

interface KehilanganDocumentProps {
  report: MissingPersonData;
  letterhead: Letterhead;
}

/**
 * Surat Tanda Penerimaan Laporan Kehilangan Orang / Keluarga atau
 * Meninggalkan Rumah (A4, siap cetak). Foto orang hilang di kanan atas bila ada.
 */
export function KehilanganDocument({ report, letterhead }: KehilanganDocumentProps) {
  const p = report.pelapor;
  const h = report.orangHilang;
  const sign = report.penandatangan;
  const office = letterhead.officeName || "Kantor Kepolisian";
  const person = [
    "seorang",
    p.jenisKelamin || "warga",
    p.kewarganegaraan ? `berkebangsaan ${p.kewarganegaraan}` : null
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <article className="lp-doc stpl-doc">
      <header className="stpl-head">
        <div className="lp-kop stpl-kop">
          {letterhead.lines.filter(Boolean).map((line, index) => (
            <div key={index}>{line}</div>
          ))}
        </div>
        {h.fotoDataUrl ? <img className="stpl-photo" src={h.fotoDataUrl} alt="" /> : null}
      </header>

      {letterhead.logoDataUrl ? (
        <img className="lp-logo stpl-logo" src={letterhead.logoDataUrl} alt="" />
      ) : (
        <div className="lp-logo-space" />
      )}

      <div className="stpl-title">
        <b>SURAT TANDA PENERIMAAN LAPORAN</b>
        <b className="stpl-underline">KEHILANGAN ORANG / KELUARGA ATAU MENINGGALKAN RUMAH</b>
        <span>Nomor : {report.reportNo}</span>
      </div>

      <ol className="stpl-points">
        <li>
          <p>
            Yang bertanda tangan dibawah ini, menerangkan bahwa {formatVisitTime(report.waktuLapor)} telah datang
            ke {office} {person}.
          </p>
          <dl className="stpl-fields">
            <Row label="Nama" value={p.nama} />
            <Row label="Tempat / Tgl Lahir" value={formatBirthPlaceDate(p.tempatLahir, p.tanggalLahir)} />
            <Row label="Agama" value={p.agama} />
            <Row label="Pekerjaan" value={p.pekerjaan} />
            <Row label="Alamat" value={p.alamat} />
            <Row label="NIK" value={p.nik} />
            <Row label="Nomor Telp / HP" value={[p.hp, p.telp].filter(Boolean).join(" / ")} />
          </dl>
        </li>
        <li>
          <p>Melaporkan telah kehilangan Orang / keluarga atau Meninggalkan Rumah dengan Identitas :</p>
          <dl className="stpl-fields">
            <Row label="Nama" value={h.nama} />
            <Row label="Tempat / Tgl Lahir" value={formatBirthPlaceDate(h.tempatLahir, h.tanggalLahir)} />
            <Row label="Agama" value={h.agama} />
            <Row label="Pekerjaan" value={h.pekerjaan} />
            <Row label="Alamat" value={h.alamat} />
          </dl>
          <dl className="stpl-fields stpl-strong">
            <Row label="CIRI – CIRI" value={h.ciri} />
            <Row label="KETERANGAN" value={h.keterangan} />
          </dl>
        </li>
        <li>
          <p>
            Surat Tanda Penerimaan Laporan Kehilangan Orang atau Keluarga dibuat dengan sebenar – benarnya dan
            dapat dipergunakan sebagaimana mestinya.
          </p>
        </li>
      </ol>

      <footer className="stpl-signers">
        <div className="lp-signer">
          <span>&nbsp;</span>
          <span className="stpl-spaced">Pelapor</span>
          <div className="lp-sign-space" />
          <span className="stpl-reporter-name">{p.nama || " "}</span>
        </div>
        <div className="lp-signer">
          <span>{[sign.kota, formatSignDate(sign.tanggal)].filter(Boolean).join(", ")}</span>
          {sign.jabatan
            .split("\n")
            .filter(Boolean)
            .map((line, index) => (
              <span key={index}>{line}</span>
            ))}
          <div className="lp-sign-space" />
          <span className="lp-sign-name">{sign.nama || " "}</span>
          <span className="lp-sign-rank">{sign.pangkat || " "}</span>
        </div>
      </footer>
    </article>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <>
      <dt>{label}</dt>
      <dd>
        <span className="lp-colon">:</span>
        <span>{value || "-"}</span>
      </dd>
    </>
  );
}
