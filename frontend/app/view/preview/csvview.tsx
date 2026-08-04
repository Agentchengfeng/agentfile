// Copyright 2025, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0

import { useTableNav } from "@table-nav/react";
import {
    createColumnHelper,
    flexRender,
    getCoreRowModel,
    getSortedRowModel,
    useReactTable,
} from "@tanstack/react-table";
import clsx from "clsx";
import Papa from "papaparse";
import { useEffect, useMemo, useRef, useState } from "react";

import { useDimensionsWithExistingRef } from "@/app/hook/useDimensions";
import "./csvview.scss";

const EstimatedRowHeight = 28;
const RowOverscan = 12;

type CSVRow = {
    [key: string]: string | number;
};

interface CSVViewProps {
    parentRef: React.RefObject<HTMLDivElement>;
    content: string;
}

const columnHelper = createColumnHelper<any>();

// TODO remove parentRef dependency -- use own height
const CSVView = ({ parentRef, content }: CSVViewProps) => {
    const headerRef = useRef<HTMLTableRowElement | null>(null);
    const probeRef = useRef<HTMLTableRowElement | null>(null);
    const tbodyRef = useRef<HTMLTableSectionElement | null>(null);

    const [tableLoaded, setTableLoaded] = useState(false);
    const [tbodyHeight, setTbodyHeight] = useState(0);
    const [rowHeight, setRowHeight] = useState(EstimatedRowHeight);
    const [scrollTop, setScrollTop] = useState(0);

    const { listeners } = useTableNav();
    const domRect = useDimensionsWithExistingRef(parentRef, 30);
    const parentHeight = domRect?.height ?? 0;

    // Parse the CSV data
    const parsedData = useMemo<CSVRow[]>(() => {
        if (!content) return [];

        // Trim the content and then check for headers based on the first row's content.
        const trimmedContent = content.trim();
        const firstRow = trimmedContent.split("\n")[0];

        // This checks if the first row starts with a letter or a quote
        const hasHeaders = !!firstRow.match(/^[a-zA-Z"]/);

        const results = Papa.parse(trimmedContent, { header: hasHeaders });

        // Check for non-header CSVs
        if (!hasHeaders && Array.isArray(results.data) && Array.isArray(results.data[0])) {
            const dataArray = results.data as string[][]; // Asserting the type
            const headers = Array.from({ length: dataArray[0].length }, (_, i) => `Column ${i + 1}`);
            results.data = dataArray.map((row) => {
                const newRow: CSVRow = {};
                row.forEach((value, index) => {
                    newRow[headers[index]] = value;
                });
                return newRow;
            });
        }

        return results.data.map((row) => {
            return Object.fromEntries(
                Object.entries(row as CSVRow).map(([key, value]) => {
                    if (typeof value === "string") {
                        const numberValue = parseFloat(value);
                        if (!isNaN(numberValue) && String(numberValue) === value) {
                            return [key, numberValue];
                        }
                    }
                    return [key, value];
                })
            ) as CSVRow;
        });
    }, [content]);

    // Column Definitions
    const columns = useMemo(() => {
        if (parsedData.length === 0) {
            return [];
        }
        const headers = Object.keys(parsedData[0]);
        return headers.map((header) =>
            columnHelper.accessor(header, {
                header: () => header,
                cell: (info) => info.renderValue(),
            })
        );
    }, [parsedData]);

    useEffect(() => {
        if (probeRef.current && headerRef.current && parsedData.length && parentRef.current) {
            const measuredRowHeight = Math.max(1, probeRef.current.offsetHeight);
            const fullTBodyHeight = measuredRowHeight * parsedData.length;
            const headerHeight = headerRef.current.offsetHeight;
            const maxHeightLessHeader = parentHeight - headerHeight;
            const nextTbodyHeight = Math.max(0, Math.min(maxHeightLessHeader, fullTBodyHeight) - 3); // 3 for the borders

            setRowHeight(measuredRowHeight);
            setTbodyHeight(nextTbodyHeight);
        }
    }, [parentHeight, parsedData]);

    useEffect(() => {
        setTableLoaded(parsedData.length > 0);
        setScrollTop(0);
    }, [parsedData]);

    const table = useReactTable({
        manualPagination: true,
        data: parsedData,
        columns,
        getCoreRowModel: getCoreRowModel(),
        getSortedRowModel: getSortedRowModel(),
    });

    const rows = table.getRowModel().rows;
    const visibleRowCount = Math.ceil(tbodyHeight / rowHeight) + RowOverscan * 2;
    const visibleStart = Math.max(0, Math.floor(scrollTop / rowHeight) - RowOverscan);
    const visibleEnd = Math.min(rows.length, visibleStart + visibleRowCount);
    const visibleRows = rows.slice(visibleStart, visibleEnd);
    const topSpacerHeight = visibleStart * rowHeight;
    const bottomSpacerHeight = Math.max(0, (rows.length - visibleEnd) * rowHeight);

    return (
        <div className={clsx("csv-view ellipsis", { show: tableLoaded })} style={{ height: "auto" }}>
            <table className="probe">
                <tbody>
                    <tr ref={probeRef}>
                        <td>dummy data</td>
                    </tr>
                </tbody>
            </table>
            <table {...listeners}>
                <thead>
                    {table.getHeaderGroups().map((headerGroup, index) => (
                        <tr key={headerGroup.id} ref={headerRef} id={headerGroup.id} tabIndex={index}>
                            {headerGroup.headers.map((header, index) => (
                                <th
                                    key={header.id}
                                    colSpan={header.colSpan}
                                    id={header.id}
                                    tabIndex={index}
                                    style={{ width: header.getSize() }}
                                >
                                    {header.isPlaceholder ? null : (
                                        <div
                                            {...{
                                                className: header.column.getCanSort()
                                                    ? "inner cursor-pointer select-none ellipsis"
                                                    : "",
                                                onClick: header.column.getToggleSortingHandler(),
                                            }}
                                        >
                                            {flexRender(header.column.columnDef.header, header.getContext())}
                                            {header.column.getIsSorted() === "asc" ? (
                                                <i className="sort-icon fa-sharp fa-solid fa-sort-up"></i>
                                            ) : header.column.getIsSorted() === "desc" ? (
                                                <i className="sort-icon fa-sharp fa-solid fa-sort-down"></i>
                                            ) : null}
                                        </div>
                                    )}
                                </th>
                            ))}
                        </tr>
                    ))}
                </thead>
                <tbody
                    style={{ height: `${tbodyHeight}px` }}
                    ref={tbodyRef}
                    onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
                >
                    {topSpacerHeight > 0 && (
                        <tr className="csv-spacer" style={{ height: `${topSpacerHeight}px` }} aria-hidden="true" />
                    )}
                    {visibleRows.map((row) => (
                        <tr key={row.id} id={row.id} tabIndex={row.index} style={{ minHeight: `${rowHeight}px` }}>
                            {row.getVisibleCells().map((cell) => (
                                <td className="ellipsis" key={cell.id} id={cell.id} tabIndex={row.index}>
                                    {flexRender(cell.column.columnDef.cell, cell.getContext())}
                                </td>
                            ))}
                        </tr>
                    ))}
                    {bottomSpacerHeight > 0 && (
                        <tr className="csv-spacer" style={{ height: `${bottomSpacerHeight}px` }} aria-hidden="true" />
                    )}
                </tbody>
            </table>
        </div>
    );
};

export { CSVView };
